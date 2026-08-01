package kr.sojang.collection.data

import androidx.room.Entity
import androidx.room.ForeignKey
import androidx.room.Index
import androidx.room.PrimaryKey

@Entity(tableName = "works")
data class WorkEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val title: String,
    val author: String,
    val type: String,
    val originalLanguage: String = ""
)

@Entity(
    tableName = "editions",
    foreignKeys = [ForeignKey(entity = WorkEntity::class, parentColumns = ["id"], childColumns = ["workId"], onDelete = ForeignKey.CASCADE)],
    indices = [Index("workId")]
)
data class EditionEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val workId: Long,
    val language: String,
    val editionName: String,
    val publisher: String,
    val imprint: String = "",
    val totalUnits: Int,
    val issueMode: Boolean = false
)

@Entity(
    tableName = "units",
    foreignKeys = [ForeignKey(entity = EditionEntity::class, parentColumns = ["id"], childColumns = ["editionId"], onDelete = ForeignKey.CASCADE)],
    indices = [Index("editionId"), Index(value = ["editionId", "number"], unique = true)]
)
data class UnitEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val editionId: Long,
    val number: Int,
    val owned: Boolean = false,
    val isbn: String = "",
    val coverUrl: String = "",
    val releaseDate: String = "",
    val memo: String = ""
)

data class EditionWithCount(
    val id: Long,
    val workId: Long,
    val language: String,
    val editionName: String,
    val publisher: String,
    val imprint: String,
    val totalUnits: Int,
    val issueMode: Boolean,
    val ownedCount: Int
)

data class WorkSummary(
    val id: Long,
    val title: String,
    val author: String,
    val type: String,
    val originalLanguage: String,
    val coverUrl: String,
    val isbn: String,
    val publisher: String
)
