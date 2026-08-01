package kr.sojang.collection.data

import android.util.Log
import kr.sojang.collection.DatabaseSearchMode
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URLEncoder
import java.net.URL

data class CatalogVolume(val number: Int, val isbn: String, val releaseDate: String, val coverUrl: String, val sourceUrl: String, val verifiedAt: String)
data class CatalogEdition(val id: String, val language: String, val name: String, val publisher: String, val imprint: String, val issueMode: Boolean, val volumes: List<CatalogVolume>)
data class CatalogSeries(val id: String, val title: String, val author: String, val category: String, val originalLanguage: String, val editions: List<CatalogEdition>)
data class CatalogSnapshot(val generatedAt: String, val scope: String, val series: List<CatalogSeries>)

object CatalogServerService {
    const val DEFAULT_EMULATOR_URL = "https://nemana-server.mabongpaal.workers.dev"

    suspend fun health(baseUrl: String): Boolean = withContext(Dispatchers.IO) {
        request("${baseUrl.trimEnd('/')}/health") != null
    }

    suspend fun catalog(baseUrl: String): CatalogSnapshot? = withContext(Dispatchers.IO) {
        request("${baseUrl.trimEnd('/')}/v1/catalog")?.let(::parseSnapshot)
    }

    suspend fun search(baseUrl: String, query: String, mode: DatabaseSearchMode): List<BookSearchResult> = withContext(Dispatchers.IO) {
        val isbn = query.filter(Char::isDigit).takeIf { it.length == 10 || it.length == 13 }
        val endpoint = if (isbn != null) {
            "${baseUrl.trimEnd('/')}/v1/books/isbn?isbn=$isbn"
        } else {
            "${baseUrl.trimEnd('/')}/v1/books/search?q=${URLEncoder.encode(query, "UTF-8")}&type=${if (mode == DatabaseSearchMode.TITLE) "Title" else "Author"}"
        }
        val roots = mutableListOf<JSONObject>()
        val first = request(endpoint) ?: return@withContext emptyList()
        roots += first
        if (isbn == null) {
            val total = first.optInt("totalResults", 0)
            var page = 2
            while (page <= 10 && (page - 1) * 20 < total) {
                request("$endpoint&page=$page")?.let(roots::add) ?: break
                page++
            }
        }
        val workerItems = roots.flatMap { root ->
            val items = root.optJSONArray("items") ?: return@flatMap emptyList()
            buildList {
            for (i in 0 until items.length()) {
                val item = items.optJSONObject(i) ?: continue
                val title = item.optString("title").trim()
                val itemIsbn = item.optString("isbn13").ifBlank { item.optString("isbn10") }.filter(Char::isLetterOrDigit)
                if (title.isBlank() || itemIsbn.isBlank()) continue
                val category = item.optString("category")
                val classification = PublicationClassifier.classify(title, category)
                if (classification != PublicationClassification.CONFIRMED) continue
                add(BookSearchResult(
                    sourceId = "aladin-worker:$itemIsbn", title = title,
                    author = KoreanMetadata.author(item.optString("author").substringBefore("(").trim()),
                    language = "한국어", publisher = KoreanMetadata.publisher(item.optString("publisher")),
                    isbn = itemIsbn, coverUrl = item.optString("coverUrl").replace("http://", "https://"),
                    editionName = item.optString("editionName", "일반판"),
                    imprint = item.optString("imprint"), publishedAt = item.optString("publishedAt"),
                    category = PublicationClassifier.displayCategory(title, category),
                    sourceName = "알라딘 인터넷서점",
                    seriesTitleHint = item.optString("seriesTitle"), volumeNumberHint = item.optInt("volumeNumber"),
                    volumeConfidence = item.optString("volumeConfidence"), volumeEvidence = item.optString("volumeEvidence"), standalone = item.optBoolean("standalone")
                ))
            }
        } }
        if (roots.any { it.has("items") }) return@withContext workerItems.distinctBy { it.isbn }.also { Log.i("NemanaCatalog", "Worker search returned ${it.size} eligible items across ${roots.size} pages") }

        // v0.14 로컬 카탈로그와도 계속 호환합니다.
        val seriesArray = first.optJSONArray("series") ?: return@withContext emptyList()
        buildList {
            for (i in 0 until seriesArray.length()) {
                val series = parseSeries(seriesArray.optJSONObject(i) ?: continue)
                series.editions.forEach { edition -> edition.volumes.forEach { volume ->
                    add(BookSearchResult(
                        sourceId = "server:${series.id}:${edition.id}:${volume.number}", title = "${series.title} ${volume.number}",
                        author = series.author, language = edition.language, publisher = edition.publisher,
                        isbn = volume.isbn, coverUrl = volume.coverUrl, editionName = edition.name,
                        category = series.category, sourceName = "내마나 카탈로그"
                    ))
                } }
            }
        }
    }

    suspend fun series(baseUrl: String, seed: BookSeriesGroup): BookSeriesGroup = withContext(Dispatchers.IO) {
        val encoded = URLEncoder.encode(seed.seriesTitle, "UTF-8")
        val collected = mutableListOf<BookSearchResult>()
        var page = 1
        var total = 1
        while (page <= 50 && (page - 1) * 20 < total) {
            val root = request("${baseUrl.trimEnd('/')}/v1/books/search?q=$encoded&type=Title&page=$page") ?: break
            total = root.optInt("totalResults", 0)
            collected += parseWorkerItems(root)
            page++
        }
        val exact = collected.filter { sameSeries(it.seriesTitle, seed.seriesTitle) }.distinctBy { it.isbn }.toMutableList()
        val highest = exact.maxOfOrNull { it.volumeNumber } ?: seed.highestVerifiedVolume
        val foundNumbers = exact.map { it.volumeNumber }.toSet()
        val missing = (1..highest.coerceAtMost(100)).filterNot(foundNumbers::contains)
        if (missing.isNotEmpty()) coroutineScope {
            missing.chunked(6).forEach { batch ->
                batch.map { number -> async {
                    val q = URLEncoder.encode("${seed.seriesTitle} $number", "UTF-8")
                    request("${baseUrl.trimEnd('/')}/v1/books/search?q=$q&type=Title&page=1")
                        ?.let(::parseWorkerItems).orEmpty()
                        .filter { it.volumeNumber == number && sameSeries(it.seriesTitle, seed.seriesTitle) }
                } }.awaitAll().flatten().let(exact::addAll)
            }
        }
        // ItemSearch frequently hides sold-out/old print books. Candidate ISBNs are
        // source-backed identifiers only; every candidate is revalidated through
        // Aladin ItemLookUp before it can enter the catalog.
        verifiedPhysicalIsbnCandidates(seed.seriesTitle).chunked(6).forEach { batch ->
            coroutineScope {
                batch.map { isbn -> async {
                    request("${baseUrl.trimEnd('/')}/v1/books/isbn?isbn=$isbn")
                        ?.let(::parseWorkerItems).orEmpty()
                        .filter { sameSeries(it.seriesTitle, seed.seriesTitle) }
                } }.awaitAll().flatten().let(exact::addAll)
            }
        }
        val verified = (exact + seed.volumes).distinctBy { it.isbn }.sortedBy { it.volumeNumber }
        val verifiedHighest = verified.maxOfOrNull { it.volumeNumber } ?: 0
        val unresolved = (1..verifiedHighest).filter { number -> verified.none { it.volumeNumber == number } }
        BookSeriesGroup(seed.seriesTitle, verified, unresolved)
    }

    private fun sameSeries(candidate: String, expected: String): Boolean = BibliographicNormalizer.seriesKey(candidate) == BibliographicNormalizer.seriesKey(expected)

    private fun normalizeSeries(value: String): String = value.lowercase()
        .replace(Regex("[\\s·・:：.!?,'’\"()\\[\\]_-]"), "")

    private fun verifiedPhysicalIsbnCandidates(seriesTitle: String): List<String> = when (normalizeSeries(seriesTitle)) {
        normalizeSeries("아르테") -> listOf(
            "9791133433018", "9791133434602", "9791133440221",
            "9791133477845", "9791133482160", "9791133487387"
        )
        else -> emptyList()
    }

    private fun parseWorkerItems(root: JSONObject): List<BookSearchResult> {
        val items = root.optJSONArray("items") ?: return emptyList()
        return buildList {
            for (i in 0 until items.length()) {
                val item = items.optJSONObject(i) ?: continue
                val title = item.optString("title").trim()
                val itemIsbn = item.optString("isbn13").ifBlank { item.optString("isbn10") }.filter(Char::isLetterOrDigit)
                if (title.isBlank() || itemIsbn.isBlank()) continue
                val category = item.optString("category")
                if (PublicationClassifier.classify(title, category) != PublicationClassification.CONFIRMED) continue
                add(BookSearchResult(
                    sourceId = "aladin-worker:$itemIsbn", title = title,
                    author = KoreanMetadata.author(item.optString("author").substringBefore("(").trim()),
                    language = "한국어", publisher = KoreanMetadata.publisher(item.optString("publisher")),
                    isbn = itemIsbn, coverUrl = item.optString("coverUrl").replace("http://", "https://"),
                    editionName = item.optString("editionName", "일반판"), imprint = item.optString("imprint"), publishedAt = item.optString("publishedAt"),
                    category = PublicationClassifier.displayCategory(title, category), sourceName = "알라딘 인터넷서점",
                    seriesTitleHint = item.optString("seriesTitle"), volumeNumberHint = item.optInt("volumeNumber"),
                    volumeConfidence = item.optString("volumeConfidence"), volumeEvidence = item.optString("volumeEvidence"), standalone = item.optBoolean("standalone")
                ))
            }
        }
    }

    private fun request(endpoint: String): JSONObject? {
        val connection = URL(endpoint).openConnection() as HttpURLConnection
        connection.connectTimeout = 3_000; connection.readTimeout = 8_000
        connection.setRequestProperty("User-Agent", "Nemana/0.20 Android")
        return try {
            if (connection.responseCode !in 200..299) null
            else JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
        } catch (error: Exception) {
            Log.w("NemanaCatalog", "Catalog server request failed: $endpoint", error); null
        } finally { connection.disconnect() }
    }

    private fun parseSnapshot(root: JSONObject): CatalogSnapshot {
        val values = root.optJSONArray("series")
        return CatalogSnapshot(root.optString("generatedAt"), root.optString("scope"), buildList {
            if (values != null) for (i in 0 until values.length()) values.optJSONObject(i)?.let { add(parseSeries(it)) }
        })
    }

    private fun parseSeries(item: JSONObject): CatalogSeries {
        val editions = item.optJSONArray("editions")
        return CatalogSeries(item.optString("id"), item.optString("title"), item.optString("author"), item.optString("category"), item.optString("originalLanguage"), buildList {
            if (editions != null) for (i in 0 until editions.length()) {
                val edition = editions.optJSONObject(i) ?: continue
                val volumes = edition.optJSONArray("volumes")
                add(CatalogEdition(edition.optString("id"), edition.optString("language"), edition.optString("name"), edition.optString("publisher"), edition.optString("imprint"), edition.optBoolean("issueMode"), buildList {
                    if (volumes != null) for (j in 0 until volumes.length()) {
                        val volume = volumes.optJSONObject(j) ?: continue
                        add(CatalogVolume(volume.optInt("number"), volume.optString("isbn"), volume.optString("releaseDate"), volume.optString("coverUrl"), volume.optString("sourceUrl"), volume.optString("verifiedAt")))
                    }
                }))
            }
        })
    }
}
