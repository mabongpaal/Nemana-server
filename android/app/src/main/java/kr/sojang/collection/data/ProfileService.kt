package kr.sojang.collection.data

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

data class ServerProfile(val name: String, val email: String, val avatarUrl: String)
data class ServerLibrary(val works: List<WorkEntity>, val editions: List<EditionEntity>, val units: List<UnitEntity>)

object ProfileService {
    private const val BASE_URL = "https://nemana-server.mabongpaal.workers.dev"

    fun session(context: Context): String = context.getSharedPreferences("nemana_profile", 0).getString("session", "").orEmpty()
    fun profile(context: Context): ServerProfile? {
        val p = context.getSharedPreferences("nemana_profile", 0)
        val email = p.getString("email", "").orEmpty()
        return if (email.isBlank()) null else ServerProfile(p.getString("name", "내마나 사용자").orEmpty(), email, p.getString("avatar", "").orEmpty())
    }

    fun login(context: Context, idToken: String): ServerProfile? {
        val response = request("POST", "/v1/auth/google", JSONObject().put("idToken", idToken).toString()) ?: return null
        val user = response.optJSONObject("user") ?: return null
        val profile = ServerProfile(user.optString("display_name", user.optString("displayName", "내마나 사용자")), user.optString("email"), user.optString("avatar_url", user.optString("avatarUrl")))
        context.getSharedPreferences("nemana_profile", 0).edit().putString("session", response.optString("session")).putString("name", profile.name).putString("email", profile.email).putString("avatar", profile.avatarUrl).apply()
        return profile
    }

    fun upload(context: Context, works: List<WorkEntity>, editions: List<EditionEntity>, units: List<UnitEntity>): Boolean {
        val library = JSONArray()
        works.forEach { work ->
            val workJson = JSONObject().put("id", work.id).put("title", work.title).put("author", work.author).put("type", work.type).put("originalLanguage", work.originalLanguage)
            val editionArray = JSONArray()
            editions.filter { it.workId == work.id }.forEach { edition ->
                val unitArray = JSONArray()
                units.filter { it.editionId == edition.id }.forEach { unit -> unitArray.put(JSONObject().put("id", unit.id).put("number", unit.number).put("owned", unit.owned).put("isbn", unit.isbn).put("coverUrl", unit.coverUrl).put("releaseDate", unit.releaseDate).put("memo", unit.memo)) }
                editionArray.put(JSONObject().put("id", edition.id).put("language", edition.language).put("editionName", edition.editionName).put("publisher", edition.publisher).put("imprint", edition.imprint).put("totalUnits", edition.totalUnits).put("issueMode", edition.issueMode).put("units", unitArray))
            }
            library.put(workJson.put("editions", editionArray))
        }
        return request("PUT", "/v1/profile/library", JSONObject().put("library", library).toString(), session(context))?.optBoolean("ok") == true
    }

    fun download(context: Context): ServerLibrary? {
        val response = request("GET", "/v1/profile", session = session(context)) ?: return null
        val library = response.optJSONArray("library") ?: JSONArray()
        val works = mutableListOf<WorkEntity>()
        val editions = mutableListOf<EditionEntity>()
        val units = mutableListOf<UnitEntity>()
        for (workIndex in 0 until library.length()) {
            val work = library.getJSONObject(workIndex)
            val workId = work.getLong("id")
            works += WorkEntity(workId, work.optString("title"), work.optString("author"), work.optString("type"), work.optString("originalLanguage"))
            val editionArray = work.optJSONArray("editions") ?: JSONArray()
            for (editionIndex in 0 until editionArray.length()) {
                val edition = editionArray.getJSONObject(editionIndex)
                val editionId = edition.getLong("id")
                editions += EditionEntity(id = editionId, workId = workId, language = edition.optString("language"), editionName = edition.optString("editionName"), publisher = edition.optString("publisher"), imprint = edition.optString("imprint"), totalUnits = edition.optInt("totalUnits"), issueMode = edition.optBoolean("issueMode"))
                val unitArray = edition.optJSONArray("units") ?: JSONArray()
                for (unitIndex in 0 until unitArray.length()) {
                    val unit = unitArray.getJSONObject(unitIndex)
                    units += UnitEntity(id = unit.getLong("id"), editionId = editionId, number = unit.optInt("number"), owned = unit.optBoolean("owned"), isbn = unit.optString("isbn"), coverUrl = unit.optString("coverUrl"), releaseDate = unit.optString("releaseDate"), memo = unit.optString("memo"))
                }
            }
        }
        return ServerLibrary(works, editions, units)
    }

    fun logout(context: Context) {
        context.getSharedPreferences("nemana_profile", 0).edit().clear().apply()
    }

    fun deleteAccount(context: Context): Boolean {
        val deleted = request("DELETE", "/v1/profile", session = session(context))?.optBoolean("ok") == true
        if (deleted) logout(context)
        return deleted
    }

    private fun request(method: String, path: String, body: String? = null, session: String = ""): JSONObject? = runCatching {
        val connection = URL(BASE_URL + path).openConnection() as HttpURLConnection
        connection.requestMethod = method; connection.connectTimeout = 10000; connection.readTimeout = 15000
        connection.setRequestProperty("Content-Type", "application/json")
        if (session.isNotBlank()) connection.setRequestProperty("Authorization", "Bearer $session")
        if (body != null) { connection.doOutput = true; connection.outputStream.use { it.write(body.toByteArray()) } }
        if (connection.responseCode !in 200..299) return@runCatching null
        JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
    }.getOrNull()
}
