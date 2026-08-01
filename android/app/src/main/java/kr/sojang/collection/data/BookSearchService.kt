package kr.sojang.collection.data

import android.util.Log
import android.graphics.BitmapFactory
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import org.json.JSONObject
import org.json.JSONArray
import java.net.HttpURLConnection
import java.net.URLEncoder
import java.net.URL

data class BookSearchResult(
    val sourceId: String,
    val title: String,
    val author: String,
    val language: String,
    val publisher: String,
    val isbn: String,
    val coverUrl: String,
    val editionName: String = "정발 일반판",
    val imprint: String = "",
    val publishedAt: String = "",
    val category: String = "검토 필요",
    val sourceName: String = "외부 도서 DB",
    val seriesTitleHint: String = "",
    val volumeNumberHint: Int = 0,
    val volumeConfidence: String = "low",
    val volumeEvidence: String = "",
    val standalone: Boolean = false
) {
    val seriesTitle: String get() = seriesTitleHint.ifBlank { splitTitle(title).first }
    val volumeNumber: Int get() = volumeNumberHint.takeIf { it > 0 } ?: splitTitle(title).second

    companion object {
        private val explicitSuffix = Regex("""(?i)(?:\s*(?:제\s*)?(\d{1,3})\s*권|\s+vol(?:ume)?\.?\s*(\d{1,3}))\s*(?:[-–—:].*)?$""")
        private val namedSuffix = Regex("""(?i)[\s._:-]+(상권?|중권?|하권?|전편|중편|후편|Ⅰ|Ⅱ|Ⅲ|Ⅳ|Ⅴ)\s*(?:[-–—:].*)?$""")
        private val bareSuffix = Regex("""[\s._:-]+(\d{1,3})\s*$""")
        private val editionWords = Regex("""(?:\(|\[)?(완전판|합본판|애장판|신장판|개정판|특장판|특별판|한정판|소장판|문고판)(?:\)|\])?""")
        fun splitTitle(value: String): Pair<String, Int> {
            val original = value.trim()
            val imprint = BibliographicNormalizer.imprint(original).imprint
            val withoutImprint = if (imprint.isBlank()) original else original.replace(Regex("""(?i)\s*[-–—:]?\s*${Regex.escape(imprint)}\s*$"""), "")
            val clean = withoutImprint.replace(editionWords, " ").replace(Regex("\\s+"), " ").trim()
            explicitSuffix.find(clean)?.let { match ->
                val number = match.groupValues.drop(1).firstNotNullOfOrNull(String::toIntOrNull) ?: 1
                val series = clean.substring(0, match.range.first).trim().trimEnd('-', ':', '.', '_').trim()
                return (series.ifBlank { clean }) to number
            }
            namedSuffix.find(clean)?.let { match ->
                val label = match.groupValues[1].uppercase()
                val number = mapOf("상" to 1, "상권" to 1, "전편" to 1, "Ⅰ" to 1, "중" to 2, "중권" to 2, "중편" to 2, "Ⅱ" to 2, "하" to 3, "하권" to 3, "후편" to 3, "Ⅲ" to 3, "Ⅳ" to 4, "Ⅴ" to 5)[label] ?: 1
                val series = clean.substring(0, match.range.first).trim().trimEnd('-', ':', '.', '_').trim()
                return (series.ifBlank { clean }) to number
            }
            if (imprint.isNotBlank()) bareSuffix.find(clean)?.let { match ->
                val series = clean.substring(0, match.range.first).trim().trimEnd('-', ':', '.', '_').trim()
                return (series.ifBlank { clean }) to (match.groupValues[1].toIntOrNull() ?: 1)
            }
            return clean.ifBlank { original } to 0
        }
    }
}

data class BookSeriesGroup(
    val seriesTitle: String,
    val volumes: List<BookSearchResult>,
    val missingVolumes: List<Int> = emptyList()
) {
    val category: String get() = volumes.firstOrNull()?.category ?: "분류 확인 필요"
    val highestVerifiedVolume: Int get() = volumes.maxOfOrNull { it.volumeNumber } ?: 0
}

enum class PublicationClassification { CONFIRMED, REVIEW_REQUIRED, EXCLUDED }

object PublicationClassifier {
    private val excludedCategory = Regex("""(?i)전자책|e-?book|DVD|Blu-?ray|블루레이|음반|문구|굿즈|토이|퍼즐|컬러링|캘린더|다이어리|아크릴|피규어|아트북|화집|일러스트집|설정집""")
    private val boxedSet = Regex("""(?i)(?:전권|완결|\d+\s*[~-]\s*\d+\s*권?).{0,18}(?:세트|박스|박스셋)|(?:세트|박스|박스셋).{0,18}(?:전권|완결|\d+\s*[~-]\s*\d+\s*권?)""")
    private val bundledGoods = Regex("""(?i)(?:굿즈|아크릴\s*(?:스탠드|키링)|피규어|인형|캘린더|다이어리|포스터|엽서|카드|스티커).{0,15}(?:동봉|포함|증정|패키지|세트)|(?:동봉|포함|증정|패키지).{0,15}(?:굿즈|아크릴|피규어|인형|캘린더|다이어리|포스터|엽서|카드|스티커)""")
    private val standaloneMerch = Regex("""(?i)\s[-–—:]\s*(?:직소\s*퍼즐|아크릴\s*(?:스탠드|키링)|피규어|포스터|캘린더|다이어리)\s*$""")
    private val confirmedCategories = listOf("만화", "라이트노벨", "코믹", "그래픽노블", "웹소설", "만화잡지")

    fun classify(title: String, category: String): PublicationClassification {
        if (excludedCategory.containsMatchIn(category)) return PublicationClassification.EXCLUDED
        if (boxedSet.containsMatchIn(title) || bundledGoods.containsMatchIn(title) || standaloneMerch.containsMatchIn(title)) return PublicationClassification.EXCLUDED
        if (confirmedCategories.any { category.contains(it, ignoreCase = true) }) return PublicationClassification.CONFIRMED
        return PublicationClassification.REVIEW_REQUIRED
    }

    fun displayCategory(title: String, category: String): String = when {
        category.contains("라이트노벨", true) -> "라이트노벨"
        title.contains("웹소설", true) || category.contains("웹소설", true) -> "웹소설"
        title.contains("만화잡지", true) || category.contains("만화잡지", true) -> "만화잡지"
        category.contains("만화", true) || category.contains("코믹", true) || category.contains("그래픽노블", true) -> "만화"
        else -> "분류 확인 필요"
    }

    fun normalizedCategory(value: String): String = when (value.trim()) {
        "만화책", "코믹", "그래픽노블" -> "만화"
        "검토 필요", "도서", "" -> "분류 확인 필요"
        else -> value.trim()
    }
}

object KoreanMetadata {
    private val languages = mapOf(
        "kor" to "한국어", "ko" to "한국어", "korean" to "한국어",
        "jpn" to "일본어", "ja" to "일본어", "japanese" to "일본어",
        "eng" to "영어", "en" to "영어", "english" to "영어",
        "swe" to "스웨덴어", "sv" to "스웨덴어", "swedish" to "스웨덴어",
        "ger" to "독일어", "deu" to "독일어", "de" to "독일어", "german" to "독일어",
        "fre" to "프랑스어", "fra" to "프랑스어", "fr" to "프랑스어", "french" to "프랑스어",
        "spa" to "스페인어", "es" to "스페인어", "ita" to "이탈리아어", "it" to "이탈리아어",
        "chi" to "중국어", "zho" to "중국어", "zh" to "중국어", "rus" to "러시아어", "ru" to "러시아어"
    )
    private val publishers = mapOf(
        "shueisha" to "슈에이샤", "kodansha" to "고단샤", "shogakukan" to "쇼가쿠칸",
        "kadokawa" to "가도카와", "hakusensha" to "하쿠센샤", "square enix" to "스퀘어 에닉스",
        "viz media" to "비즈 미디어", "yen press" to "옌 프레스", "seven seas" to "세븐시즈"
    )
    private val people = mapOf(
        "eiichiro oda" to "오다 에이치로", "oda eiichiro" to "오다 에이치로",
        "尾田栄一郎" to "오다 에이치로", "akutami gege" to "아쿠타미 게게",
        "gege akutami" to "아쿠타미 게게", "吾峠呼世晴" to "고토게 코요하루"
    )
    fun language(value: String) = languages[value.trim().lowercase()] ?: value.ifBlank { "언어 미상" }
    fun publisher(value: String) = publishers[value.trim().lowercase()] ?: value.ifBlank { "출판사 미상" }
    fun author(value: String) = people[value.trim().lowercase()] ?: people[value.trim()] ?: value.ifBlank { "저자 미상" }
    fun isPrimaryEdition(value: String): Boolean = language(value) in setOf("한국어", "일본어")
}

object BookSearchService {
    suspend fun resolveCover(isbn: String, language: String, aladinKey: String = "", nationalLibraryKey: String = ""): String = withContext(Dispatchers.IO) {
        if (isbn.isBlank()) return@withContext ""
        val candidates = buildList {
            // No-key providers are the default cover databases.
            openBdCover(isbn)?.let(::add)
            add("https://ndlsearch.ndl.go.jp/thumbnail/$isbn.jpg")
            add("https://covers.openlibrary.org/b/isbn/$isbn-L.jpg?default=false")
            // Credentialed Korean databases are optional accuracy boosters.
            if (aladinKey.isNotBlank()) addAll(searchAladin(isbn, aladinKey).map { it.coverUrl })
            if (nationalLibraryKey.isNotBlank()) addAll(searchNationalLibrary(isbn, nationalLibraryKey).map { it.coverUrl })
        }.filter(String::isNotBlank).distinct()
        candidates.firstOrNull(::isUsableCover).orEmpty()
    }

    private fun openBdCover(isbn: String): String? = try {
        val connection = URL("https://api.openbd.jp/v1/get?isbn=$isbn").openConnection() as HttpURLConnection
        connection.connectTimeout = 8_000; connection.readTimeout = 10_000
        try {
            if (connection.responseCode !in 200..299) null else JSONArray(connection.inputStream.bufferedReader().use { it.readText() }).optJSONObject(0)?.optJSONObject("summary")?.optString("cover")?.takeIf(String::isNotBlank)
        } finally { connection.disconnect() }
    } catch (error: Exception) { Log.w("NemanaBookSearch", "openBD cover lookup failed", error); null }

    private fun isUsableCover(candidate: String): Boolean = try {
        val connection = URL(candidate).openConnection() as HttpURLConnection
        connection.connectTimeout = 8_000; connection.readTimeout = 12_000
        connection.setRequestProperty("User-Agent", "Nemana/0.13 (Android personal library)")
        try {
            if (connection.responseCode !in 200..299 || !connection.contentType.orEmpty().startsWith("image/")) false
            else {
                val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeStream(connection.inputStream, null, options)
                options.outWidth >= 80 && options.outHeight >= 100
            }
        } finally { connection.disconnect() }
    } catch (error: Exception) { false }
    suspend fun search(rawQuery: String, aladinKey: String = "", nationalLibraryKey: String = ""): List<BookSearchResult> = withContext(Dispatchers.IO) {
        val query = rawQuery.trim()
        if (query.isBlank()) return@withContext emptyList()
        coroutineScope {
            val openLibrary = async { searchOpenLibrary(query) }
            val openBd = async { searchOpenBd(query) }
            val aladin = async { if (aladinKey.isBlank()) emptyList() else searchAladin(query, aladinKey) }
            val nationalLibrary = async { if (nationalLibraryKey.isBlank()) emptyList() else searchNationalLibrary(query, nationalLibraryKey) }
            (aladin.await() + nationalLibrary.await() + openBd.await() + openLibrary.await())
                .distinctBy { it.isbn.ifBlank { "${it.title}|${it.publisher}" }.lowercase() }
                .take(24)
        }
    }

    private fun searchOpenBd(query: String): List<BookSearchResult> {
        val isbn = query.filter(Char::isDigit).takeIf { it.length == 10 || it.length == 13 } ?: return emptyList()
        val connection = URL("https://api.openbd.jp/v1/get?isbn=$isbn").openConnection() as HttpURLConnection
        connection.connectTimeout = 8_000; connection.readTimeout = 10_000
        return try {
            if (connection.responseCode !in 200..299) emptyList() else {
                val item = JSONArray(connection.inputStream.bufferedReader().use { it.readText() }).optJSONObject(0) ?: return emptyList()
                val summary = item.optJSONObject("summary") ?: return emptyList()
                val title = summary.optString("title").trim()
                if (title.isBlank()) emptyList() else listOf(BookSearchResult(
                    sourceId = "openbd:$isbn", title = title,
                    author = KoreanMetadata.author(summary.optString("author")), language = "일본어",
                    publisher = KoreanMetadata.publisher(summary.optString("publisher")), isbn = isbn,
                    coverUrl = summary.optString("cover").replace("http://", "https://")
                ))
            }
        } catch (error: Exception) {
            Log.w("NemanaBookSearch", "openBD search failed", error); emptyList()
        } finally { connection.disconnect() }
    }

    private fun searchNationalLibrary(query: String, key: String): List<BookSearchResult> {
        val digits = query.filter(Char::isDigit).takeIf { it.length == 10 || it.length == 13 }
        val parameter = if (digits != null) "isbn=$digits" else "title=${URLEncoder.encode(query, "UTF-8")}"
        val endpoint = "https://www.nl.go.kr/seoji/SearchApi.do?cert_key=${URLEncoder.encode(key, "UTF-8")}&result_style=json&page_no=1&page_size=20&$parameter"
        val root = readJson(endpoint, "Nemana/0.12") ?: return emptyList()
        val records = mutableListOf<JSONObject>()
        fun collect(value: Any?) {
            when (value) {
                is JSONObject -> {
                    if (value.has("EA_ISBN") || value.has("TITLE_URL")) records += value
                    val keys = value.keys(); while (keys.hasNext()) collect(value.opt(keys.next()))
                }
                is JSONArray -> for (i in 0 until value.length()) collect(value.opt(i))
            }
        }
        collect(root)
        return records.mapIndexedNotNull { index, item ->
            val title = item.optString("TITLE").trim(); if (title.isBlank()) return@mapIndexedNotNull null
            val isbn = item.optString("EA_ISBN").filter(Char::isDigit)
            BookSearchResult(
                sourceId = "nlk:${item.optString("CONTROL_NO", isbn.ifBlank { index.toString() })}",
                title = listOf(title, item.optString("VOL")).filter(String::isNotBlank).joinToString(" "),
                author = KoreanMetadata.author(item.optString("AUTHOR")), language = "한국어",
                publisher = KoreanMetadata.publisher(item.optString("PUBLISHER")), isbn = isbn,
                coverUrl = item.optString("TITLE_URL").replace("http://", "https://")
            )
        }
    }

    private fun searchAladin(query: String, key: String): List<BookSearchResult> {
        val digits = query.filter(Char::isDigit).takeIf { it.length == 10 || it.length == 13 }
        val endpoint = if (digits != null) {
            "https://www.aladin.co.kr/ttb/api/ItemLookUp.aspx?ttbkey=${URLEncoder.encode(key, "UTF-8")}&ItemIdType=ISBN13&ItemId=$digits&output=js&Version=20131101&Cover=Big"
        } else {
            "https://www.aladin.co.kr/ttb/api/ItemSearch.aspx?ttbkey=${URLEncoder.encode(key, "UTF-8")}&Query=${URLEncoder.encode(query, "UTF-8")}&QueryType=Title&MaxResults=20&start=1&SearchTarget=Book&output=js&Version=20131101&Cover=Big"
        }
        val root = readJson(endpoint, "Nemana/1.0") ?: return emptyList()
        val items = root.optJSONArray("item") ?: return emptyList()
        return buildList {
            for (i in 0 until items.length()) {
                val item = items.optJSONObject(i) ?: continue
                val title = item.optString("title").trim(); if (title.isBlank()) continue
                val isbn = item.optString("isbn13").ifBlank { item.optString("isbn") }
                add(BookSearchResult(
                    sourceId = "aladin:${item.optString("itemId", isbn)}",
                    title = title,
                    author = KoreanMetadata.author(item.optString("author").substringBefore("(").trim()),
                    language = "한국어",
                    publisher = KoreanMetadata.publisher(item.optString("publisher")),
                    isbn = isbn,
                    coverUrl = item.optString("cover").replace("http://", "https://")
                ))
            }
        }
    }

    private fun readJson(endpoint: String, agent: String): JSONObject? {
        val connection = URL(endpoint).openConnection() as HttpURLConnection
        connection.connectTimeout = 10_000
        connection.readTimeout = 12_000
        connection.setRequestProperty("User-Agent", agent)
        return try {
            if (connection.responseCode !in 200..299) null
            else JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
        } catch (error: Exception) {
            Log.e("NemanaBookSearch", "Book database request failed", error); null
        } finally { connection.disconnect() }
    }

    private fun searchGoogle(query: String): List<BookSearchResult> {
        val digits = query.filter(Char::isDigit).takeIf { it.length == 10 || it.length == 13 }
        val q = if (digits != null) "isbn:$digits" else query
        val root = readJson("https://www.googleapis.com/books/v1/volumes?q=${URLEncoder.encode(q, "UTF-8")}&maxResults=20", "Nemana/0.7") ?: return emptyList()
        val items = root.optJSONArray("items") ?: return emptyList()
        return buildList {
            for (i in 0 until items.length()) {
                val item = items.optJSONObject(i) ?: continue
                val info = item.optJSONObject("volumeInfo") ?: continue
                val title = info.optString("title").trim(); if (title.isBlank()) continue
                val ids = info.optJSONArray("industryIdentifiers")
                var isbn = digits.orEmpty()
                if (ids != null) for (j in 0 until ids.length()) {
                    val id = ids.optJSONObject(j) ?: continue
                    if (id.optString("type") == "ISBN_13") isbn = id.optString("identifier")
                    else if (isbn.isBlank() && id.optString("type") == "ISBN_10") isbn = id.optString("identifier")
                }
                val image = info.optJSONObject("imageLinks")
                val cover = listOf("extraLarge", "large", "medium", "small", "thumbnail")
                    .firstNotNullOfOrNull { image?.optString(it)?.takeIf(String::isNotBlank) }.orEmpty()
                    .replace("http://", "https://")
                add(BookSearchResult(
                    "google:${item.optString("id", i.toString())}", title,
                    KoreanMetadata.author(info.optJSONArray("authors")?.optString(0).orEmpty()),
                    KoreanMetadata.language(info.optString("language")),
                    KoreanMetadata.publisher(info.optString("publisher")), isbn, cover
                ))
            }
        }
    }

    private fun searchOpenLibrary(query: String): List<BookSearchResult> {
        val digits = query.filter(Char::isDigit).takeIf { it.length == 10 || it.length == 13 }
        val parameter = if (digits != null) "isbn=$digits" else "title=${URLEncoder.encode(query, "UTF-8")}"
        val root = readJson("https://openlibrary.org/search.json?$parameter&fields=key,title,author_name,language,publisher,isbn,cover_i&limit=16", "Nemana/0.7") ?: return emptyList()
        val docs = root.optJSONArray("docs") ?: return emptyList()
        return buildList {
            for (i in 0 until docs.length()) {
                val doc = docs.optJSONObject(i) ?: continue
                val title = doc.optString("title").trim(); if (title.isBlank()) continue
                val isbns = doc.optJSONArray("isbn")
                val isbn = if (isbns != null && isbns.length() > 0) isbns.optString(0) else digits.orEmpty()
                val coverId = doc.optLong("cover_i", -1)
                val cover = if (coverId > 0) "https://covers.openlibrary.org/b/id/$coverId-L.jpg" else if (isbn.isNotBlank()) "https://covers.openlibrary.org/b/isbn/$isbn-L.jpg" else ""
                add(BookSearchResult(
                    "openlibrary:${doc.optString("key", i.toString())}", title,
                    KoreanMetadata.author(doc.optJSONArray("author_name")?.optString(0).orEmpty()),
                    KoreanMetadata.language(doc.optJSONArray("language")?.optString(0).orEmpty()),
                    KoreanMetadata.publisher(doc.optJSONArray("publisher")?.optString(0).orEmpty()), isbn, cover
                ))
            }
        }
    }
}
