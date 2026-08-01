package kr.sojang.collection.data

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Transaction
import kotlinx.coroutines.flow.Flow

@Dao
interface CollectionDao {
    @Query("SELECT * FROM works ORDER BY title") fun observeWorks(): Flow<List<WorkEntity>>
    @Query("""SELECT w.*, COALESCE((SELECT u.coverUrl FROM editions e JOIN units u ON u.editionId = e.id WHERE e.workId = w.id AND u.number = 1 AND u.coverUrl != '' ORDER BY CASE WHEN e.language IN ('한국어','kor','ko') THEN 0 WHEN e.language IN ('일본어','jpn','ja') THEN 1 ELSE 2 END, e.id LIMIT 1), '') AS coverUrl, COALESCE((SELECT u.isbn FROM editions e JOIN units u ON u.editionId = e.id WHERE e.workId = w.id AND u.number = 1 AND u.isbn != '' ORDER BY CASE WHEN e.language IN ('한국어','kor','ko') THEN 0 WHEN e.language IN ('일본어','jpn','ja') THEN 1 ELSE 2 END, e.id LIMIT 1), '') AS isbn, COALESCE((SELECT e.publisher FROM editions e JOIN units u ON u.editionId = e.id WHERE e.workId = w.id AND u.number = 1 ORDER BY CASE WHEN e.language IN ('한국어','kor','ko') THEN 0 WHEN e.language IN ('일본어','jpn','ja') THEN 1 ELSE 2 END, e.id LIMIT 1), '') AS publisher FROM works w WHERE EXISTS (SELECT 1 FROM editions e JOIN units u ON u.editionId = e.id WHERE e.workId = w.id AND u.owned = 1) ORDER BY w.title""")
    fun observeWorkSummaries(): Flow<List<WorkSummary>>
    @Query("SELECT COUNT(*) FROM works") suspend fun workCount(): Int
    @Query("SELECT * FROM works WHERE id = :id") fun observeWork(id: Long): Flow<WorkEntity?>
    @Query("SELECT * FROM works WHERE title = :title COLLATE NOCASE LIMIT 1") suspend fun findWork(title: String): WorkEntity?
    @Query("SELECT * FROM editions WHERE workId = :workId AND language = :language AND publisher = :publisher AND editionName = :editionName LIMIT 1")
    suspend fun findEdition(workId: Long, language: String, publisher: String, editionName: String): EditionEntity?
    @Query("SELECT * FROM units WHERE editionId = :editionId AND number = :number LIMIT 1") suspend fun findUnit(editionId: Long, number: Int): UnitEntity?
    @Query("SELECT * FROM units WHERE isbn = :isbn LIMIT 1") suspend fun findUnitByIsbn(isbn: String): UnitEntity?
    @Query("SELECT isbn FROM units WHERE owned = 1 AND isbn != ''") fun observeOwnedIsbns(): Flow<List<String>>
    @Query("""SELECT e.*, SUM(CASE WHEN u.owned = 1 THEN 1 ELSE 0 END) AS ownedCount FROM editions e LEFT JOIN units u ON u.editionId = e.id WHERE e.workId = :workId GROUP BY e.id ORDER BY e.language, e.editionName""")
    fun observeEditions(workId: Long): Flow<List<EditionWithCount>>
    @Query("SELECT * FROM units WHERE editionId = :editionId ORDER BY number") fun observeUnits(editionId: Long): Flow<List<UnitEntity>>
    @Query("SELECT * FROM units WHERE editionId = :editionId ORDER BY number") suspend fun getUnitsForEdition(editionId: Long): List<UnitEntity>
    @Insert suspend fun insertWork(work: WorkEntity): Long
    @Insert suspend fun insertEdition(edition: EditionEntity): Long
    @Insert(onConflict = OnConflictStrategy.REPLACE) suspend fun insertUnits(units: List<UnitEntity>)
    @Query("UPDATE units SET owned = :owned WHERE id = :id") suspend fun setOwned(id: Long, owned: Boolean)
    @Query("UPDATE units SET owned = :owned WHERE editionId = :editionId") suspend fun setAllOwned(editionId: Long, owned: Boolean)
    @Query("UPDATE editions SET totalUnits = :total WHERE id = :id AND totalUnits < :total") suspend fun expandEdition(id: Long, total: Int)
    @Query("UPDATE editions SET imprint = :imprint WHERE id = :id AND imprint = ''") suspend fun updateImprint(id: Long, imprint: String)
    @Query("UPDATE editions SET workId = :workId WHERE id = :id") suspend fun moveEdition(id: Long, workId: Long)
    @Query("DELETE FROM editions WHERE id = :id") suspend fun deleteEdition(id: Long)
    @Query("DELETE FROM works WHERE id = :id") suspend fun deleteWork(id: Long)
    @Query("SELECT * FROM units WHERE isbn != ''") suspend fun getUnitsWithIsbn(): List<UnitEntity>
    @Query("UPDATE units SET coverUrl = :coverUrl WHERE id = :id") suspend fun updateCover(id: Long, coverUrl: String)
    @Query("UPDATE units SET releaseDate = :releaseDate WHERE id = :id AND releaseDate = ''") suspend fun updateReleaseDate(id: Long, releaseDate: String)
    @Query("SELECT * FROM works") suspend fun getAllWorks(): List<WorkEntity>
    @Query("SELECT * FROM editions") suspend fun getAllEditions(): List<EditionEntity>
    @Query("SELECT * FROM units") suspend fun getAllUnits(): List<UnitEntity>
    @Query("DELETE FROM units") suspend fun deleteAllUnits()
    @Query("DELETE FROM editions") suspend fun deleteAllEditions()
    @Query("DELETE FROM works") suspend fun deleteAllWorks()

    @Transaction suspend fun replaceLibrary(works: List<WorkEntity>, editions: List<EditionEntity>, units: List<UnitEntity>) {
        deleteAllUnits(); deleteAllEditions(); deleteAllWorks()
        works.forEach { insertWork(it) }
        editions.forEach { insertEdition(it) }
        insertUnits(units)
    }

    @Transaction suspend fun syncCatalog(snapshot: CatalogSnapshot) {
        snapshot.series.forEach { series ->
            val workId = findWork(series.title)?.id ?: insertWork(WorkEntity(title = series.title, author = series.author, type = series.category, originalLanguage = series.originalLanguage))
            series.editions.forEach { edition ->
                val editionId = findEdition(workId, edition.language, edition.publisher, edition.name)?.id
                    ?: insertEdition(EditionEntity(workId = workId, language = edition.language, editionName = edition.name, publisher = edition.publisher, imprint = edition.imprint, totalUnits = edition.volumes.size, issueMode = edition.issueMode))
                updateImprint(editionId, edition.imprint)
                expandEdition(editionId, edition.volumes.size)
                edition.volumes.forEach { volume ->
                    val existing = findUnit(editionId, volume.number)
                    insertUnits(listOf(UnitEntity(
                        id = existing?.id ?: 0, editionId = editionId, number = volume.number,
                        owned = existing?.owned ?: false, isbn = volume.isbn,
                        coverUrl = volume.coverUrl.ifBlank { existing?.coverUrl.orEmpty() }, releaseDate = volume.releaseDate,
                        memo = "출처: ${volume.sourceUrl}\n확인: ${volume.verifiedAt}"
                    )))
                }
            }
        }
    }

    @Transaction suspend fun addEdition(workId: Long, language: String, name: String, publisher: String, total: Int, issueMode: Boolean = false): Long {
        val id = insertEdition(EditionEntity(workId = workId, language = language, editionName = name, publisher = publisher, totalUnits = total, issueMode = issueMode))
        insertUnits((1..total).map { UnitEntity(editionId = id, number = it) })
        return id
    }

    @Transaction suspend fun addSearchResult(title: String, author: String, language: String, publisher: String, isbn: String, coverUrl: String): Long {
        val workId = findWork(title)?.id ?: insertWork(WorkEntity(title = title, author = author, type = "도서", originalLanguage = language))
        val editionId = insertEdition(EditionEntity(workId = workId, language = language, editionName = "검색 등록판", publisher = publisher, totalUnits = 1))
        insertUnits(listOf(UnitEntity(editionId = editionId, number = 1, owned = true, isbn = isbn, coverUrl = coverUrl)))
        return workId
    }

    @Transaction suspend fun addSeriesResults(seriesTitle: String, results: List<BookSearchResult>): Long {
        require(results.isNotEmpty())
        val first = results.first()
        val normalizedTitle = BibliographicNormalizer.seriesTitle(seriesTitle)
        val workId = getAllWorks().firstOrNull { BibliographicNormalizer.seriesKey(it.title) == BibliographicNormalizer.seriesKey(normalizedTitle) && BibliographicNormalizer.creatorKey(it.author) == BibliographicNormalizer.creatorKey(first.author) }?.id
            ?: insertWork(WorkEntity(title = normalizedTitle, author = first.author, type = first.category, originalLanguage = first.language))
        results.forEach { result ->
            val metadata = BibliographicNormalizer.imprint(result.title, result.publisher)
            val publisher = result.publisher.ifBlank { metadata.publisher }
            val imprint = result.imprint.ifBlank { metadata.imprint }
            val groupTotal = results.filter { it.language == result.language && it.publisher == result.publisher && it.editionName == result.editionName }.maxOf { it.volumeNumber }
            val editionId = findEdition(workId, result.language, publisher, result.editionName)?.id ?: insertEdition(EditionEntity(workId = workId, language = result.language, editionName = result.editionName, publisher = publisher, imprint = imprint, totalUnits = groupTotal))
            updateImprint(editionId, imprint)
            expandEdition(editionId, groupTotal)
            val existing = findUnit(editionId, result.volumeNumber)
            insertUnits(listOf(UnitEntity(id = existing?.id ?: 0, editionId = editionId, number = result.volumeNumber, owned = existing?.owned ?: false, isbn = result.isbn, coverUrl = result.coverUrl, releaseDate = result.publishedAt, memo = existing?.memo.orEmpty())))
        }
        return workId
    }

    @Transaction suspend fun mergeSplitSeries() {
        val works = getAllWorks()
        works.groupBy { "${BibliographicNormalizer.seriesKey(it.title)}|${BibliographicNormalizer.creatorKey(it.author)}" }.values
            .filter { it.size > 1 && BibliographicNormalizer.seriesKey(it.first().title).isNotBlank() }
            .forEach { group ->
                val primary = group.minBy { it.id }
                group.filter { it.id != primary.id }.forEach { duplicate ->
                    getAllEditions().filter { it.workId == duplicate.id }.forEach { source ->
                        val target = findEdition(primary.id, source.language, source.publisher, source.editionName)
                        if (target == null) moveEdition(source.id, primary.id) else {
                            getAllUnits().filter { it.editionId == source.id }.forEach { unit ->
                                val current = findUnit(target.id, unit.number)
                                insertUnits(listOf(unit.copy(id = current?.id ?: 0, editionId = target.id, owned = unit.owned || current?.owned == true, isbn = unit.isbn.ifBlank { current?.isbn.orEmpty() }, coverUrl = unit.coverUrl.ifBlank { current?.coverUrl.orEmpty() }, releaseDate = unit.releaseDate.ifBlank { current?.releaseDate.orEmpty() })))
                            }
                            expandEdition(target.id, source.totalUnits)
                            updateImprint(target.id, source.imprint)
                            deleteEdition(source.id)
                        }
                    }
                    deleteWork(duplicate.id)
                }
            }
    }

    @Transaction suspend fun toggleRemoteVolume(seriesTitle: String, results: List<BookSearchResult>, isbn: String) {
        addSeriesResults(seriesTitle, results)
        findUnitByIsbn(isbn)?.let { setOwned(it.id, !it.owned) }
    }

    @Transaction suspend fun seedOwnedSeries(group: BookSeriesGroup) {
        addSeriesResults(group.seriesTitle, group.volumes)
        group.volumes.forEach { volume -> findUnitByIsbn(volume.isbn)?.let { setOwned(it.id, true) } }
    }
}
