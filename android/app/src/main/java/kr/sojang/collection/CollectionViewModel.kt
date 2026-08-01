package kr.sojang.collection

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kr.sojang.collection.data.*
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.launch
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

enum class ShelfView { COVERS, NUMBERS }
enum class LibraryView { LIST, DEFAULT, GRID }
enum class DatabaseSearchMode { TITLE, AUTHOR }

class CollectionViewModel(app: Application) : AndroidViewModel(app) {
    private val dao = AppDatabase.get(app).collectionDao()
    private val preferences = app.getSharedPreferences("nemana_settings", 0)
    val works = dao.observeWorkSummaries().stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())
    val ownedIsbns = dao.observeOwnedIsbns().stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())
    private val _remoteResults = MutableStateFlow<List<BookSearchResult>>(emptyList())
    val remoteGroups: StateFlow<List<BookSeriesGroup>> = _remoteResults
        .map { results -> results.groupBy { BibliographicNormalizer.seriesKey(it.seriesTitle) }.values.map { matches -> BookSeriesGroup(BibliographicNormalizer.seriesTitle(matches.first().seriesTitle), matches.sortedWith(compareBy<BookSearchResult> { it.editionName }.thenBy { it.volumeNumber })) } }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())
    private val _searching = MutableStateFlow(false)
    val searching: StateFlow<Boolean> = _searching.asStateFlow()
    private val _remoteSeries = MutableStateFlow<BookSeriesGroup?>(null)
    val remoteSeries: StateFlow<BookSeriesGroup?> = _remoteSeries.asStateFlow()
    private val _seriesLoading = MutableStateFlow(false)
    val seriesLoading: StateFlow<Boolean> = _seriesLoading.asStateFlow()
    private val _shelfView = MutableStateFlow(if (preferences.getString("shelf_view", "covers") == "numbers") ShelfView.NUMBERS else ShelfView.COVERS)
    val shelfView: StateFlow<ShelfView> = _shelfView.asStateFlow()
    private val _libraryView = MutableStateFlow(runCatching { LibraryView.valueOf(preferences.getString("library_view", "DEFAULT")!!) }.getOrDefault(LibraryView.DEFAULT))
    val libraryView: StateFlow<LibraryView> = _libraryView.asStateFlow()
    private val _showInternational = MutableStateFlow(preferences.getBoolean("show_international", false))
    val showInternational: StateFlow<Boolean> = _showInternational.asStateFlow()
    private val _searchHistory = MutableStateFlow(preferences.getString("search_history", "").orEmpty().split("\n").filter(String::isNotBlank))
    val searchHistory: StateFlow<List<String>> = _searchHistory.asStateFlow()
    private val _aladinKey = MutableStateFlow(preferences.getString("aladin_key", "").orEmpty())
    val aladinKeyConfigured: StateFlow<Boolean> = _aladinKey.map { it.isNotBlank() }.stateIn(viewModelScope, SharingStarted.Eagerly, _aladinKey.value.isNotBlank())
    private val _nationalLibraryKey = MutableStateFlow(preferences.getString("national_library_key", "").orEmpty())
    val nationalLibraryKeyConfigured: StateFlow<Boolean> = _nationalLibraryKey.map { it.isNotBlank() }.stateIn(viewModelScope, SharingStarted.Eagerly, _nationalLibraryKey.value.isNotBlank())
    private val savedServerUrl = preferences.getString("catalog_server_url", null)
    private val initialServerUrl = if (savedServerUrl.isNullOrBlank() || savedServerUrl in setOf("http://10.0.2.2:8787", "http://127.0.0.1:8787")) {
        CatalogServerService.DEFAULT_EMULATOR_URL
    } else savedServerUrl
    private val _catalogServerUrl = MutableStateFlow(initialServerUrl)
    val catalogServerUrl: StateFlow<String> = _catalogServerUrl.asStateFlow()
    private val _catalogStatus = MutableStateFlow("연결 확인 중")
    val catalogStatus: StateFlow<String> = _catalogStatus.asStateFlow()
    private val _profile = MutableStateFlow(ProfileService.profile(app))
    val profile: StateFlow<ServerProfile?> = _profile.asStateFlow()
    private val _profileStatus = MutableStateFlow(if (_profile.value == null) "로그인하지 않음" else "서버 프로필 연결됨")
    val profileStatus: StateFlow<String> = _profileStatus.asStateFlow()

    init {
        if (savedServerUrl != initialServerUrl) preferences.edit().putString("catalog_server_url", initialServerUrl).apply()
        viewModelScope.launch { dao.mergeSplitSeries() }
    }

    fun completeGoogleLogin(idToken: String) = viewModelScope.launch {
        _profileStatus.value = "Google 계정 확인 중"
        val signedIn = withContext(Dispatchers.IO) { ProfileService.login(getApplication(), idToken) }
        _profile.value = signedIn
        _profileStatus.value = if (signedIn == null) "로그인 실패 · 서버 설정을 확인하세요" else "${signedIn.name} · 서버 프로필 연결됨"
        if (signedIn != null) reconcileProfile()
    }

    private fun reconcileProfile() = viewModelScope.launch {
        _profileStatus.value = "서재 확인 중"
        if (dao.workCount() == 0) {
            val remote = withContext(Dispatchers.IO) { ProfileService.download(getApplication()) }
            if (remote != null && remote.works.isNotEmpty()) {
                dao.replaceLibrary(remote.works, remote.editions, remote.units)
                _profileStatus.value = "${_profile.value?.name} · 서버 서재 복원 완료"
                return@launch
            }
        }
        syncProfile()
    }

    fun syncProfile() = viewModelScope.launch {
        if (_profile.value == null) return@launch
        _profileStatus.value = "서재 동기화 중"
        val allWorks = dao.getAllWorks(); val allEditions = dao.getAllEditions(); val allUnits = dao.getAllUnits()
        val ok = withContext(Dispatchers.IO) { ProfileService.upload(getApplication(), allWorks, allEditions, allUnits) }
        _profileStatus.value = if (ok) "${_profile.value?.name} · 동기화 완료" else "동기화 실패 · 로컬 서재는 유지됨"
    }

    fun logout() {
        ProfileService.logout(getApplication())
        _profile.value = null
        _profileStatus.value = "로그인하지 않음"
    }

    fun deleteAccount() = viewModelScope.launch {
        _profileStatus.value = "계정 삭제 중"
        val deleted = withContext(Dispatchers.IO) { ProfileService.deleteAccount(getApplication()) }
        if (deleted) {
            _profile.value = null
            _profileStatus.value = "내마나 서버 계정이 삭제됨"
        } else {
            _profileStatus.value = "계정 삭제 실패 · 다시 시도하세요"
        }
    }

    fun work(id: Long) = dao.observeWork(id)
    fun editions(workId: Long) = dao.observeEditions(workId)
    fun units(editionId: Long) = dao.observeUnits(editionId)
    fun refreshEditionMetadata(editionId: Long) = viewModelScope.launch {
        dao.getUnitsForEdition(editionId).filter { it.isbn.isNotBlank() && it.releaseDate.isBlank() }.forEach { unit ->
            val result = CatalogServerService.search(CatalogServerService.DEFAULT_EMULATOR_URL, unit.isbn, DatabaseSearchMode.TITLE).firstOrNull() ?: return@forEach
            if (result.publishedAt.isNotBlank()) dao.updateReleaseDate(unit.id, result.publishedAt)
            if (result.imprint.isNotBlank()) dao.updateImprint(editionId, result.imprint)
        }
    }
    fun setOwned(unit: UnitEntity, owned: Boolean) = viewModelScope.launch { dao.setOwned(unit.id, owned); syncProfile() }
    fun setAllOwned(editionId: Long, owned: Boolean) = viewModelScope.launch { dao.setAllOwned(editionId, owned) }
    fun setShelfView(value: ShelfView) { _shelfView.value = value; preferences.edit().putString("shelf_view", if (value == ShelfView.COVERS) "covers" else "numbers").apply() }
    fun setLibraryView(value: LibraryView) { _libraryView.value = value; preferences.edit().putString("library_view", value.name).apply() }
    fun setShowInternational(value: Boolean) { _showInternational.value = value; preferences.edit().putBoolean("show_international", value).apply() }
    fun searchDatabase(query: String, mode: DatabaseSearchMode) = viewModelScope.launch {
        val normalized = query.trim()
        if (normalized.isBlank()) return@launch
        val history = (listOf(normalized) + _searchHistory.value.filterNot { it.equals(normalized, true) }).take(8)
        _searchHistory.value = history
        preferences.edit().putString("search_history", history.joinToString("\n")).apply()
        _remoteResults.value = emptyList()
        _searching.value = true
        val serverResults = CatalogServerService.search(CatalogServerService.DEFAULT_EMULATOR_URL, normalized, mode)
        _remoteResults.value = if (serverResults.isNotEmpty()) serverResults else BookSearchService.search(normalized, _aladinKey.value, _nationalLibraryKey.value).filter {
            PublicationClassifier.classify(it.title, it.category) == PublicationClassification.CONFIRMED &&
                if (mode == DatabaseSearchMode.TITLE) normalizeSearch(it.title).contains(normalizeSearch(normalized))
                else normalizeSearch(it.author).contains(normalizeSearch(normalized))
        }
        _searching.value = false
    }
    private fun normalizeSearch(value: String) = java.text.Normalizer.normalize(value, java.text.Normalizer.Form.NFKC).lowercase().replace(Regex("[\\s·・:：.!?,'’\"()\\[\\]_-]"), "")
    suspend fun suggestions(query: String, mode: DatabaseSearchMode): List<String> {
        val normalized = query.trim()
        if (normalized.isBlank()) return emptyList()
        return CatalogServerService.search(CatalogServerService.DEFAULT_EMULATOR_URL, normalized, mode)
            .flatMap { if (mode == DatabaseSearchMode.TITLE) listOf(it.seriesTitle) else listOf(it.author) }
            .map(String::trim).filter(String::isNotBlank).distinctBy(String::lowercase).take(8)
    }
    fun clearSearchHistory() { _searchHistory.value = emptyList(); preferences.edit().remove("search_history").apply() }
    fun openRemoteSeries(group: BookSeriesGroup) = viewModelScope.launch {
        _remoteSeries.value = group
        _seriesLoading.value = true
        _remoteSeries.value = CatalogServerService.series(CatalogServerService.DEFAULT_EMULATOR_URL, group)
        _seriesLoading.value = false
    }
    fun closeRemoteSeries() { _remoteSeries.value = null; _seriesLoading.value = false }
    fun toggleRemoteVolume(group: BookSeriesGroup, volume: BookSearchResult) = viewModelScope.launch {
        dao.toggleRemoteVolume(group.seriesTitle, group.volumes, volume.isbn)
        syncProfile()
    }
    private val _coverRefreshing = MutableStateFlow(false)
    val coverRefreshing: StateFlow<Boolean> = _coverRefreshing.asStateFlow()
    fun saveAladinKey(value: String) { _aladinKey.value = value.trim(); preferences.edit().putString("aladin_key", value.trim()).apply(); refreshAllCovers() }
    fun removeAladinKey() { _aladinKey.value = ""; preferences.edit().remove("aladin_key").apply() }
    fun saveNationalLibraryKey(value: String) { _nationalLibraryKey.value = value.trim(); preferences.edit().putString("national_library_key", value.trim()).apply(); refreshAllCovers() }
    fun removeNationalLibraryKey() { _nationalLibraryKey.value = ""; preferences.edit().remove("national_library_key").apply() }
    fun saveCatalogServerUrl(value: String) {
        val normalized = value.trim().trimEnd('/')
        if (normalized.isBlank()) return
        _catalogServerUrl.value = normalized
        preferences.edit().putString("catalog_server_url", normalized).apply()
        syncCatalog()
    }
    fun syncCatalog() = viewModelScope.launch {
        _catalogStatus.value = "연결 확인 중"
        val snapshot = CatalogServerService.catalog(_catalogServerUrl.value)
        if (snapshot == null) {
            _catalogStatus.value = if (CatalogServerService.health(_catalogServerUrl.value)) {
                "연결됨 · 알라딘 실물 도서 검색 사용"
            } else {
                "연결 안 됨 · 보조 데이터베이스 사용"
            }
        } else {
            dao.syncCatalog(snapshot)
            _catalogStatus.value = "연결됨 · 시리즈 ${snapshot.series.size}개 · ${snapshot.generatedAt.substringBefore('T')} 확인"
            refreshCovers()
        }
    }
    fun refreshAllCovers() = viewModelScope.launch { refreshCovers() }
    private suspend fun refreshCovers() {
        _coverRefreshing.value = true
        try { dao.getUnitsWithIsbn().forEach { unit ->
            val cover = CatalogServerService.search(CatalogServerService.DEFAULT_EMULATOR_URL, unit.isbn, DatabaseSearchMode.TITLE).firstOrNull()?.coverUrl
                .orEmpty().ifBlank { BookSearchService.resolveCover(unit.isbn, "", _aladinKey.value, _nationalLibraryKey.value) }
            if (cover.isNotBlank()) dao.updateCover(unit.id, cover)
        } } finally { _coverRefreshing.value = false }
    }
    fun addSeriesGroup(group: BookSeriesGroup) = viewModelScope.launch {
        dao.addSeriesResults(group.seriesTitle, group.volumes)
        val ids = group.volumes.map { it.sourceId }.toSet()
        _remoteResults.value = _remoteResults.value.filterNot { it.sourceId in ids }
    }

}
