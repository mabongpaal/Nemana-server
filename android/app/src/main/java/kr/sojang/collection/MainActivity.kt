package kr.sojang.collection

import android.app.Activity
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import coil.compose.AsyncImage
import kr.sojang.collection.data.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential

private val Paper = Color(0xFFF7F1E8)
private val SurfaceWarm = Color(0xFFFFFAF3)
private val Terracotta = Color(0xFFB85C3E)
private val Ink = Color(0xFF2D2926)
private val Muted = Color(0xFF7D746D)
private val Line = Color(0xFFE6DBCF)
private val PublicationFilters = listOf("전체", "만화", "라이트노벨", "웹소설", "만화잡지", "분류 확인 필요")

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) { super.onCreate(savedInstanceState); setContent { NemanaTheme { NemanaApp() } } }
}

@Composable private fun NemanaTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = lightColorScheme(primary = Terracotta, background = Paper, surface = SurfaceWarm, onBackground = Ink, onSurface = Ink), content = content)
}

@Composable private fun NemanaApp(vm: CollectionViewModel = viewModel()) {
    var selected by rememberSaveable { mutableStateOf<Long?>(null) }
    val remoteSeries by vm.remoteSeries.collectAsStateWithLifecycle()
    val seriesLoading by vm.seriesLoading.collectAsStateWithLifecycle()
    val ownedIsbns by vm.ownedIsbns.collectAsStateWithLifecycle()
    BackHandler(selected != null || remoteSeries != null) {
        if (selected != null) selected = null else vm.closeRemoteSeries()
    }
    Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.statusBars)) {
        when {
            selected != null -> WorkScreen(vm, selected!!) { selected = null }
            remoteSeries != null -> RemoteSeriesScreen(vm, remoteSeries!!, seriesLoading, ownedIsbns.toSet(), vm::closeRemoteSeries)
            else -> LibraryScreen(vm, open = { selected = it }, openRemote = vm::openRemoteSeries)
        }
    }
}

@Composable private fun LibraryScreen(vm: CollectionViewModel, open: (Long) -> Unit, openRemote: (BookSeriesGroup) -> Unit) {
    val works by vm.works.collectAsStateWithLifecycle()
    val remoteGroups by vm.remoteGroups.collectAsStateWithLifecycle()
    val searching by vm.searching.collectAsStateWithLifecycle()
    val searchHistory by vm.searchHistory.collectAsStateWithLifecycle()
    val libraryView by vm.libraryView.collectAsStateWithLifecycle()
    val profile by vm.profile.collectAsStateWithLifecycle()
    val profileStatus by vm.profileStatus.collectAsStateWithLifecycle()
    var databaseQuery by rememberSaveable { mutableStateOf("") }
    var libraryQuery by rememberSaveable { mutableStateOf("") }
    var databaseSearchActive by rememberSaveable { mutableStateOf(false) }
    var searchMode by rememberSaveable { mutableStateOf(DatabaseSearchMode.TITLE) }
    var searchSubmitted by rememberSaveable { mutableStateOf(false) }
    var searchCategory by rememberSaveable { mutableStateOf("전체") }
    var libraryCategory by rememberSaveable { mutableStateOf("전체") }
    var searchScope by rememberSaveable { mutableStateOf("전체 만화") }
    var suggestions by remember { mutableStateOf(emptyList<String>()) }
    var lastBackAt by remember { mutableLongStateOf(0L) }
    var librarySearchExpanded by rememberSaveable { mutableStateOf(true) }
    var showProfileMenu by rememberSaveable { mutableStateOf(false) }
    var showDeleteConfirm by rememberSaveable { mutableStateOf(false) }
    val context = LocalContext.current
    val activity = context as? Activity
    val listState = rememberLazyListState()
    val defaultState = rememberLazyListState()
    val gridState = rememberLazyGridState()
    val scope = rememberCoroutineScope()
    val credentialManager = remember { CredentialManager.create(context) }
    fun signInWithGoogle() {
        if (BuildConfig.GOOGLE_WEB_CLIENT_ID.isBlank()) {
            Toast.makeText(context, "Google OAuth 웹 클라이언트 ID를 빌드에 등록해야 합니다", Toast.LENGTH_LONG).show(); return
        }
        scope.launch {
            runCatching {
                val option = GetSignInWithGoogleOption.Builder(BuildConfig.GOOGLE_WEB_CLIENT_ID).build()
                val result = credentialManager.getCredential(context, GetCredentialRequest.Builder().addCredentialOption(option).build())
                val custom = result.credential as? CustomCredential ?: error("Google credential missing")
                val google = GoogleIdTokenCredential.createFrom(custom.data)
                vm.completeGoogleLogin(google.idToken)
            }.onFailure { Toast.makeText(context, "Google 로그인을 완료하지 못했습니다", Toast.LENGTH_SHORT).show() }
        }
    }
    LaunchedEffect(databaseQuery, searchMode, searchSubmitted) {
        suggestions = emptyList()
        if (!searchSubmitted && databaseQuery.isNotBlank()) {
            delay(350)
            suggestions = vm.suggestions(databaseQuery, searchMode)
        }
    }
    fun submitSearch() {
        if (databaseQuery.isNotBlank()) { searchSubmitted = true; suggestions = emptyList(); vm.searchDatabase(databaseQuery, searchMode) }
    }
    val visible = works.filter {
        PublicationClassifier.normalizedCategory(it.type) != "아트워크" &&
        (libraryQuery.isBlank() || if (searchMode == DatabaseSearchMode.TITLE) it.title.contains(libraryQuery, true) else it.author.contains(libraryQuery, true)) &&
            (libraryCategory == "전체" || PublicationClassifier.normalizedCategory(it.type) == libraryCategory)
    }
    LaunchedEffect(libraryView, databaseSearchActive) {
        if (databaseSearchActive) return@LaunchedEffect
        var previous = 0
        val positions = when (libraryView) {
            LibraryView.LIST -> snapshotFlow { listState.firstVisibleItemIndex * 10000 + listState.firstVisibleItemScrollOffset }
            LibraryView.DEFAULT -> snapshotFlow { defaultState.firstVisibleItemIndex * 10000 + defaultState.firstVisibleItemScrollOffset }
            LibraryView.GRID -> snapshotFlow { gridState.firstVisibleItemIndex * 10000 + gridState.firstVisibleItemScrollOffset }
        }
        positions.distinctUntilChanged().collectLatest { current ->
            if (current > previous + 6) librarySearchExpanded = false
            else if (current < previous - 6 || current == 0) librarySearchExpanded = true
            previous = current
        }
    }
    BackHandler {
        if (databaseSearchActive && searchSubmitted) {
            searchSubmitted = false
        } else if (databaseSearchActive) {
            databaseSearchActive = false
        } else {
            val now = System.currentTimeMillis()
            if (now - lastBackAt <= 2000L) activity?.finish()
            else {
                lastBackAt = now
                Toast.makeText(context, "뒤로가기를 한 번 더 누르면 종료됩니다", Toast.LENGTH_SHORT).show()
            }
        }
    }
    Scaffold(containerColor = Paper, topBar = {
        if (!searchSubmitted) Row(Modifier.fillMaxWidth().padding(22.dp, 18.dp, 12.dp, 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) { Text("내마나", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold); Text(if (profile == null) "나의 만화·도서 컬렉션" else profileStatus, color = Muted, style = MaterialTheme.typography.labelSmall, maxLines = 1) }
            if (profile == null) TextButton(onClick = ::signInWithGoogle, contentPadding = PaddingValues(horizontal = 7.dp)) { Text("로그인", style = MaterialTheme.typography.labelSmall) }
            else AccountButton(profile!!, onClick = { showProfileMenu = true })
            IconButton(onClick = { databaseSearchActive = true; searchSubmitted = false }) { GalleryIcon(GalleryIconType.SEARCH, "전체 만화 검색") }
        }
    }) { padding ->
        Column(Modifier.padding(padding).padding(horizontal = 18.dp)) {
            if (databaseSearchActive) Row(verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = { databaseSearchActive = false }, contentPadding = PaddingValues(end = 10.dp)) { Text("이전") }
                Text("검색", Modifier.weight(1f), fontWeight = FontWeight.Bold, style = MaterialTheme.typography.labelLarge)
            }
            if (databaseSearchActive) Spacer(Modifier.height(6.dp))
            if (databaseSearchActive) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                FilterChip(modifier = Modifier.weight(1f), selected = searchScope == "전체 만화", onClick = { searchScope = "전체 만화"; searchSubmitted = false }, label = { Text("전체 만화", Modifier.fillMaxWidth(), maxLines = 1, textAlign = TextAlign.Center, style = MaterialTheme.typography.labelSmall) })
                FilterChip(modifier = Modifier.weight(1f), selected = searchScope == "내 서재", onClick = { searchScope = "내 서재"; searchSubmitted = false }, label = { Text("내 서재", Modifier.fillMaxWidth(), maxLines = 1, textAlign = TextAlign.Center, style = MaterialTheme.typography.labelSmall) })
                VerticalDivider(Modifier.height(28.dp).padding(horizontal = 2.dp), color = Line)
                FilterChip(modifier = Modifier.weight(1f), selected = searchMode == DatabaseSearchMode.TITLE, onClick = { searchMode = DatabaseSearchMode.TITLE; searchSubmitted = false }, label = { Text("제목 검색", Modifier.fillMaxWidth(), maxLines = 1, textAlign = TextAlign.Center, style = MaterialTheme.typography.labelSmall) })
                FilterChip(modifier = Modifier.weight(1f), selected = searchMode == DatabaseSearchMode.AUTHOR, onClick = { searchMode = DatabaseSearchMode.AUTHOR; searchSubmitted = false }, label = { Text("작가 검색", Modifier.fillMaxWidth(), maxLines = 1, textAlign = TextAlign.Center, style = MaterialTheme.typography.labelSmall) })
            }
            if (databaseSearchActive) CategoryFilterRow(if (searchScope == "전체 만화") searchCategory else libraryCategory) { if (searchScope == "전체 만화") searchCategory = it else libraryCategory = it }
            if (databaseSearchActive && searchScope == "전체 만화") OutlinedTextField(databaseQuery, { databaseQuery = it; searchSubmitted = false }, Modifier.fillMaxWidth(), placeholder = { Text(if (searchMode == DatabaseSearchMode.TITLE) "책 제목으로 검색" else "작가명으로 검색") }, singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search), keyboardActions = KeyboardActions(onSearch = { submitSearch() }),
                trailingIcon = { TextButton(onClick = { submitSearch() }, enabled = databaseQuery.isNotBlank() && !searching) { Text(if (searching) "검색 중" else "검색") } }, shape = RoundedCornerShape(16.dp))
            if (databaseSearchActive && searchScope == "전체 만화") {
                SearchModeContent(searchHistory, suggestions, remoteGroups, searching, searchSubmitted, searchCategory, setCategory = { searchCategory = it }, choose = { databaseQuery = it; searchSubmitted = false }, search = { databaseQuery = it; searchSubmitted = true; vm.searchDatabase(it, searchMode) }, clearHistory = vm::clearSearchHistory, open = openRemote)
            } else if (databaseSearchActive) {
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(libraryQuery, { libraryQuery = it; searchSubmitted = false }, Modifier.fillMaxWidth(), placeholder = { Text("소장 만화 검색") }, singleLine = true, keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search), keyboardActions = KeyboardActions(onSearch = { if (libraryQuery.isNotBlank()) searchSubmitted = true }), trailingIcon = { TextButton(onClick = { if (libraryQuery.isNotBlank()) searchSubmitted = true }) { Text("검색") } }, shape = RoundedCornerShape(16.dp))
                Spacer(Modifier.height(12.dp))
                LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) { items(visible, key = { it.id }) { WorkTextRow(it) { open(it.id) } } }
            } else {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("내 서재", Modifier.weight(1f), fontWeight = FontWeight.Bold)
                    LibraryViewButton(GalleryIconType.LIST, "목록 보기", libraryView == LibraryView.LIST) { vm.setLibraryView(LibraryView.LIST) }
                    LibraryViewButton(GalleryIconType.CARD, "표지와 제목 보기", libraryView == LibraryView.DEFAULT) { vm.setLibraryView(LibraryView.DEFAULT) }
                    LibraryViewButton(GalleryIconType.GRID, "표지 보기", libraryView == LibraryView.GRID) { vm.setLibraryView(LibraryView.GRID) }
                }; Spacer(Modifier.height(10.dp))
                when (libraryView) {
                    LibraryView.LIST -> LazyColumn(state = listState, verticalArrangement = Arrangement.spacedBy(8.dp)) { items(visible, key = { it.id }) { WorkTextRow(it) { open(it.id) } } }
                    LibraryView.DEFAULT -> LazyColumn(state = defaultState, verticalArrangement = Arrangement.spacedBy(10.dp)) { items(visible, key = { it.id }) { WorkCard(it) { open(it.id) } } }
                    LibraryView.GRID -> LazyVerticalGrid(state = gridState, columns = GridCells.Fixed(3), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) { items(visible, key = { it.id }) { WorkCoverCard(it) { open(it.id) } } }
                }
            }
        }
    }
    if (showProfileMenu && profile != null) AlertDialog(
        onDismissRequest = { showProfileMenu = false },
        title = { Row(verticalAlignment = Alignment.CenterVertically) { AccountAvatar(profile!!, 52); Spacer(Modifier.width(12.dp)); Column { Text(profile!!.name, fontWeight = FontWeight.Bold); Text(profile!!.email, color = Muted, style = MaterialTheme.typography.bodySmall) } } },
        text = { Column { TextButton(onClick = { vm.syncProfile(); showProfileMenu = false }, modifier = Modifier.fillMaxWidth()) { Text("지금 동기화", Modifier.fillMaxWidth()) }; TextButton(onClick = { vm.logout(); showProfileMenu = false }, modifier = Modifier.fillMaxWidth()) { Text("로그아웃", Modifier.fillMaxWidth()) }; TextButton(onClick = { showProfileMenu = false; showDeleteConfirm = true }, modifier = Modifier.fillMaxWidth(), colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error)) { Text("계정 삭제", Modifier.fillMaxWidth()) } } },
        confirmButton = { TextButton(onClick = { showProfileMenu = false }) { Text("닫기") } }
    )
    if (showDeleteConfirm) AlertDialog(
        onDismissRequest = { showDeleteConfirm = false },
        title = { Text("내마나 계정을 삭제할까요?") },
        text = { Text("Cloudflare 서버의 프로필과 동기화된 서재가 영구 삭제됩니다. 이 기기의 로컬 서재는 유지됩니다.") },
        confirmButton = { TextButton(onClick = { vm.deleteAccount(); showDeleteConfirm = false }, colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error)) { Text("서버 계정 삭제") } },
        dismissButton = { TextButton(onClick = { showDeleteConfirm = false }) { Text("취소") } }
    )
}

@Composable private fun AccountButton(profile: ServerProfile, onClick: () -> Unit) {
    var imageFailed by remember(profile.avatarUrl) { mutableStateOf(false) }
    TextButton(onClick = onClick, contentPadding = PaddingValues(horizontal = 7.dp)) {
        if (profile.avatarUrl.isNotBlank() && !imageFailed) AsyncImage(profile.avatarUrl, "${profile.name} 프로필", Modifier.size(34.dp).clip(CircleShape), contentScale = ContentScale.Crop, onError = { imageFailed = true })
        else Text(profile.name.ifBlank { "프로필" }, maxLines = 1, style = MaterialTheme.typography.labelSmall)
    }
}

@Composable private fun AccountAvatar(profile: ServerProfile, size: Int) {
    var failed by remember(profile.avatarUrl) { mutableStateOf(false) }
    if (profile.avatarUrl.isNotBlank() && !failed) AsyncImage(profile.avatarUrl, "${profile.name} 프로필", Modifier.size(size.dp).clip(CircleShape), contentScale = ContentScale.Crop, onError = { failed = true })
    else Surface(Modifier.size(size.dp), shape = CircleShape, color = Color(0xFFF1D8CB)) { Box(contentAlignment = Alignment.Center) { Text(profile.name.take(1).ifBlank { "나" }, fontWeight = FontWeight.Bold, color = Terracotta) } }
}

@Composable private fun ColumnScope.SearchModeContent(history: List<String>, suggestions: List<String>, groups: List<BookSeriesGroup>, searching: Boolean, submitted: Boolean, category: String, setCategory: (String) -> Unit, choose: (String) -> Unit, search: (String) -> Unit, clearHistory: () -> Unit, open: (BookSeriesGroup) -> Unit) {
    Spacer(Modifier.height(18.dp))
    if (submitted && groups.isNotEmpty()) {
        Text("검색 결과", fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(6.dp))
        val filtered = groups.filter { category == "전체" || PublicationClassifier.normalizedCategory(it.category) == category }
        LazyVerticalGrid(columns = GridCells.Fixed(2), modifier = Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(14.dp), contentPadding = PaddingValues(bottom = 18.dp)) { items(filtered, key = { it.seriesTitle }) { group -> DatabaseSeriesCard(group) { open(group) } } }
    } else if (submitted && searching) {
        Box(Modifier.fillMaxWidth().padding(40.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
    } else if (!submitted && suggestions.isNotEmpty()) {
        Text("연관 검색어", fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(8.dp))
        LazyColumn(verticalArrangement = Arrangement.spacedBy(4.dp)) { items(suggestions) { item -> TextButton(onClick = { choose(item) }, modifier = Modifier.fillMaxWidth()) { Text(item, Modifier.fillMaxWidth()) } } }
    } else if (!submitted && history.isNotEmpty()) {
        Spacer(Modifier.height(22.dp))
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) { Text("최근 검색", fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f)); TextButton(onClick = clearHistory) { Text("기록 삭제") } }
        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) { items(history) { item -> SuggestionChip(onClick = { search(item) }, label = { Text(item) }) } }
    }
}

@Composable private fun CategoryFilterRow(selected: String, select: (String) -> Unit) {
    LazyRow(horizontalArrangement = Arrangement.spacedBy(7.dp), contentPadding = PaddingValues(vertical = 7.dp)) {
        items(PublicationFilters) { value -> FilterChip(selected = selected == value, onClick = { select(value) }, label = { Text(value) }) }
    }
}

private enum class GalleryIconType { SEARCH, LIST, CARD, GRID }

@Composable private fun GalleryIcon(type: GalleryIconType, description: String, tint: Color = LocalContentColor.current) {
    Canvas(Modifier.size(24.dp)) {
        val stroke = 1.8.dp.toPx()
        when (type) {
            GalleryIconType.SEARCH -> {
                drawCircle(tint, radius = size.minDimension * .29f, center = center.copy(x = size.width * .43f, y = size.height * .42f), style = Stroke(stroke))
                drawLine(tint, start = center.copy(x = size.width * .64f, y = size.height * .63f), end = center.copy(x = size.width * .84f, y = size.height * .83f), strokeWidth = stroke, cap = StrokeCap.Round)
            }
            GalleryIconType.LIST -> repeat(3) { row ->
                val y = size.height * (.25f + row * .25f)
                drawCircle(tint, radius = stroke * .75f, center = center.copy(x = size.width * .18f, y = y))
                drawLine(tint, start = center.copy(x = size.width * .34f, y = y), end = center.copy(x = size.width * .86f, y = y), strokeWidth = stroke, cap = StrokeCap.Round)
            }
            GalleryIconType.CARD -> {
                drawRoundRect(tint, topLeft = center.copy(x = size.width * .12f, y = size.height * .19f), size = size.copy(width = size.width * .31f, height = size.height * .62f), cornerRadius = androidx.compose.ui.geometry.CornerRadius(stroke), style = Stroke(stroke))
                drawLine(tint, center.copy(x = size.width * .52f, y = size.height * .37f), center.copy(x = size.width * .88f, y = size.height * .37f), stroke, StrokeCap.Round)
                drawLine(tint, center.copy(x = size.width * .52f, y = size.height * .58f), center.copy(x = size.width * .79f, y = size.height * .58f), stroke, StrokeCap.Round)
            }
            GalleryIconType.GRID -> repeat(2) { row -> repeat(2) { column ->
                drawRoundRect(tint, topLeft = center.copy(x = size.width * (.14f + column * .4f), y = size.height * (.14f + row * .4f)), size = size.copy(width = size.width * .31f, height = size.height * .31f), cornerRadius = androidx.compose.ui.geometry.CornerRadius(stroke), style = Stroke(stroke))
            } }
        }
    }
}

@Composable private fun LibraryViewButton(type: GalleryIconType, description: String, selected: Boolean, click: () -> Unit) {
    IconButton(onClick = click, colors = IconButtonDefaults.iconButtonColors(contentColor = if (selected) Terracotta else Muted)) {
        GalleryIcon(type, description)
    }
}

@Composable private fun DatabaseSeriesCard(group: BookSeriesGroup, open: () -> Unit) {
    val representative = group.volumes.firstOrNull { it.volumeNumber == 1 } ?: group.volumes.first()
    Surface(Modifier.clickable(onClick = open), shape = RoundedCornerShape(18.dp), color = SurfaceWarm, tonalElevation = 1.dp) {
        Column(Modifier.fillMaxWidth().padding(10.dp)) {
            Box(Modifier.fillMaxWidth().height(190.dp).background(Line, RoundedCornerShape(12.dp)), contentAlignment = Alignment.Center) {
                SmartCover(representative.coverUrl, representative.isbn, group.seriesTitle)
            }
            Spacer(Modifier.height(8.dp)); Text(group.seriesTitle, maxLines = 2, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.labelMedium)
            Text(representative.author, maxLines = 1, color = Muted, style = MaterialTheme.typography.labelSmall)
            Text(representative.category, maxLines = 1, color = Muted, style = MaterialTheme.typography.labelSmall)
            Text(group.volumes.joinToString(" · ") { volumeDisplay(it.volumeNumber) }, maxLines = 2, color = Terracotta, style = MaterialTheme.typography.labelSmall)
            if (group.missingVolumes.isNotEmpty()) Text("누락 확인 중: ${group.missingVolumes.joinToString(", ")}권", color = Muted, style = MaterialTheme.typography.labelSmall)
            Text("시리즈 보기 →", color = Terracotta, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.labelSmall, modifier = Modifier.padding(top = 7.dp))
        }
    }
}

@Composable private fun WorkTextRow(work: WorkSummary, open: () -> Unit) {
    Surface(Modifier.fillMaxWidth().clickable(onClick = open), shape = RoundedCornerShape(14.dp), color = SurfaceWarm) {
        Column(Modifier.padding(16.dp, 12.dp)) {
            Text(work.title, fontWeight = FontWeight.Bold)
            Text(KoreanMetadata.author(work.author), color = Muted, style = MaterialTheme.typography.bodySmall)
            Text(KoreanMetadata.publisher(work.publisher), color = Muted, style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable private fun WorkCoverCard(work: WorkSummary, open: () -> Unit) {
    Column(Modifier.clickable(onClick = open)) {
        Surface(Modifier.fillMaxWidth().aspectRatio(2f / 3f), shape = RoundedCornerShape(12.dp), color = Line) { SmartCover(work.coverUrl, work.isbn, "${work.title} 대표 표지") }
        Spacer(Modifier.height(5.dp)); Text(work.title, maxLines = 2, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold)
    }
}

@Composable private fun RemoteSeriesScreen(vm: CollectionViewModel, group: BookSeriesGroup, loading: Boolean, ownedIsbns: Set<String>, back: () -> Unit) {
    val shelfView by vm.shelfView.collectAsStateWithLifecycle()
    Scaffold(containerColor = Paper, topBar = {
        Row(Modifier.fillMaxWidth().padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = back) { Text("검색") }
            Column(Modifier.weight(1f)) {
                Text(group.seriesTitle, fontWeight = FontWeight.Bold)
                Text("한국어 · 정발 일반판", color = Muted, style = MaterialTheme.typography.labelSmall)
            }
        }
    }) { padding ->
        Column(Modifier.padding(padding).fillMaxSize()) {
            if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (!loading) Text(
                if (group.missingVolumes.isEmpty()) "1~${group.highestVerifiedVolume}권 ISBN 연속성 확인" else "ISBN 미확인 권수: ${group.missingVolumes.joinToString(", ")}권",
                Modifier.padding(horizontal = 18.dp, vertical = 5.dp), color = if (group.missingVolumes.isEmpty()) Muted else Terracotta, style = MaterialTheme.typography.labelSmall
            )
            Row(Modifier.fillMaxWidth().padding(18.dp, 12.dp, 18.dp, 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(if (shelfView == ShelfView.COVERS) "발매 표지" else "권수 목록", fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                FilterChip(selected = shelfView == ShelfView.COVERS, onClick = { vm.setShelfView(ShelfView.COVERS) }, label = { Text("표지") })
                Spacer(Modifier.width(6.dp)); FilterChip(selected = shelfView == ShelfView.NUMBERS, onClick = { vm.setShelfView(ShelfView.NUMBERS) }, label = { Text("숫자") })
            }
            if (shelfView == ShelfView.COVERS) {
                LazyVerticalGrid(columns = GridCells.Fixed(3), modifier = Modifier.weight(1f), contentPadding = PaddingValues(18.dp), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                    items(group.volumes, key = { it.isbn }) { volume ->
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Surface(Modifier.fillMaxWidth().aspectRatio(2f / 3f), shape = RoundedCornerShape(12.dp), color = Line) { SmartCover(volume.coverUrl, volume.isbn, "${volumeDisplay(volume.volumeNumber)} 표지") }
                            Spacer(Modifier.height(5.dp)); Text(volumeDisplay(volume.volumeNumber), style = MaterialTheme.typography.labelSmall)
                        }
                    }
                }
            } else {
                Text("숫자를 눌러 소장 여부를 변경합니다.", color = Muted, style = MaterialTheme.typography.labelSmall, modifier = Modifier.padding(horizontal = 18.dp))
                LazyVerticalGrid(columns = GridCells.Fixed(5), modifier = Modifier.weight(1f), contentPadding = PaddingValues(18.dp), horizontalArrangement = Arrangement.spacedBy(9.dp), verticalArrangement = Arrangement.spacedBy(9.dp)) {
                    items(group.volumes, key = { it.isbn }) { volume ->
                        val owned = volume.isbn in ownedIsbns
                        Surface(Modifier.fillMaxWidth().aspectRatio(1f).clickable(enabled = volume.volumeNumber > 0) { vm.toggleRemoteVolume(group, volume) }, shape = RoundedCornerShape(12.dp), color = if (owned) Terracotta else SurfaceWarm, border = if (owned) null else BorderStroke(1.dp, Line)) {
                            Box(contentAlignment = Alignment.Center) { Text(if (volume.volumeNumber > 0) "${volume.volumeNumber}" else "?", color = if (owned) Color.White else Muted, fontWeight = if (owned) FontWeight.Bold else FontWeight.Normal) }
                        }
                    }
                }
            }
        }
    }
}

private fun volumeDisplay(number: Int): String = if (number > 0) "${number}권" else "권수 미확인"

@Composable private fun WorkCard(work: WorkSummary, open: () -> Unit) {
    Surface(Modifier.fillMaxWidth().clickable(onClick = open), shape = RoundedCornerShape(20.dp), color = SurfaceWarm, tonalElevation = 1.dp) {
        Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(102.dp, 138.dp).background(Terracotta, RoundedCornerShape(12.dp)), contentAlignment = Alignment.Center) {
                SmartCover(work.coverUrl, work.isbn, "${work.title} 대표 표지")
            }
            Spacer(Modifier.width(14.dp)); Column {
                Text(work.title, fontWeight = FontWeight.Bold)
                Text("${work.type} · ${KoreanMetadata.author(work.author)}", color = Muted, style = MaterialTheme.typography.bodySmall)
                Text(KoreanMetadata.publisher(work.publisher), color = Muted, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

@Composable private fun WorkScreen(vm: CollectionViewModel, workId: Long, back: () -> Unit) {
    val work by vm.work(workId).collectAsStateWithLifecycle(null)
    val editions by vm.editions(workId).collectAsStateWithLifecycle(emptyList())
    val showInternational by vm.showInternational.collectAsStateWithLifecycle()
    val shelfView by vm.shelfView.collectAsStateWithLifecycle()
    var selectedEdition by rememberSaveable(workId) { mutableStateOf<Long?>(null) }
    val visibleEditions = editions.filter { showInternational || KoreanMetadata.language(it.language) == "한국어" || it.ownedCount > 0 }
    val edition = visibleEditions.firstOrNull { it.id == selectedEdition } ?: visibleEditions.firstOrNull()
    LaunchedEffect(edition?.id, showInternational) { if (edition != null && selectedEdition != edition.id) selectedEdition = edition.id }
    LaunchedEffect(edition?.id) { edition?.let { vm.refreshEditionMetadata(it.id) } }
    Scaffold(containerColor = Paper, topBar = {
        Row(Modifier.fillMaxWidth().padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = back) { Text("내 서재") }
            Column(Modifier.weight(1f)) { Text(work?.title.orEmpty(), fontWeight = FontWeight.Bold); Text("${work?.type.orEmpty()} · ${KoreanMetadata.author(work?.author.orEmpty())}", color = Muted, style = MaterialTheme.typography.labelSmall) }
        }
    }) { padding ->
        Column(Modifier.padding(padding).fillMaxSize()) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 18.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("미보유 판본 보기", Modifier.weight(1f), style = MaterialTheme.typography.labelMedium)
                Switch(checked = showInternational, onCheckedChange = vm::setShowInternational)
            }
            Spacer(Modifier.height(8.dp))
            LazyRow(contentPadding = PaddingValues(horizontal = 18.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                items(visibleEditions, key = { it.id }) { e -> EditionChip(e, e.id == edition?.id) { selectedEdition = e.id } }
            }
            edition?.let { EditionShelf(vm, it, shelfView, work) }
        }
    }
}

@Composable private fun EditionChip(e: EditionWithCount, selected: Boolean, click: () -> Unit) {
    Surface(Modifier.clickable(onClick = click), shape = RoundedCornerShape(16.dp), color = if (selected) Color(0xFFF1D8CB) else SurfaceWarm, border = if (selected) null else BorderStroke(1.dp, Line)) {
        Column(Modifier.padding(13.dp, 10.dp)) {
            Text("${KoreanMetadata.language(e.language)} · ${e.editionName}", fontWeight = FontWeight.Bold, style = MaterialTheme.typography.labelLarge)
            Text("${KoreanMetadata.publisher(e.publisher)} · ${e.ownedCount}/${e.totalUnits}", color = Muted, style = MaterialTheme.typography.labelSmall)
        }
    }
}

@Composable private fun ColumnScope.EditionShelf(vm: CollectionViewModel, edition: EditionWithCount, shelfView: ShelfView, work: WorkEntity?) {
    val units by vm.units(edition.id).collectAsStateWithLifecycle(emptyList())
    val ownedUnits = units.filter { it.owned }
    var enlargedUnit by remember { mutableStateOf<UnitEntity?>(null) }
    val first = units.firstOrNull { it.number == 1 } ?: units.firstOrNull()
    val years = units.mapNotNull { Regex("""(?:19|20)\d{2}""").find(it.releaseDate)?.value }.distinct().sorted()
    Surface(Modifier.fillMaxWidth().padding(18.dp, 12.dp, 18.dp, 4.dp), shape = RoundedCornerShape(18.dp), color = SurfaceWarm, border = BorderStroke(1.dp, Line)) {
        Row(Modifier.padding(14.dp), verticalAlignment = Alignment.Top) {
            Surface(Modifier.width(94.dp).aspectRatio(2f / 3f), shape = RoundedCornerShape(11.dp), color = Line) {
                SmartCover(first?.coverUrl.orEmpty(), first?.isbn.orEmpty(), "${work?.title.orEmpty()} 1권 표지")
            }
            Spacer(Modifier.width(14.dp))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(work?.title.orEmpty(), fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleMedium)
                Text(KoreanMetadata.author(work?.author.orEmpty()), color = Muted, style = MaterialTheme.typography.bodySmall)
                Text("${work?.type.orEmpty()} · 전 ${edition.totalUnits}${if (edition.issueMode) "호" else "권"}", style = MaterialTheme.typography.bodySmall)
                Text("출판사 · ${KoreanMetadata.publisher(edition.publisher)}", style = MaterialTheme.typography.bodySmall)
                Text("출판 레이블 · ${edition.imprint.ifBlank { "없음" }}", style = MaterialTheme.typography.bodySmall)
                Text("발매 연도 · ${when { years.size >= 2 -> "${years.first()} - ${years.last()}"; years.size == 1 -> years.first(); else -> "확인 중" }}", style = MaterialTheme.typography.bodySmall)
            }
        }
    }
    Row(Modifier.fillMaxWidth().padding(18.dp, 18.dp, 18.dp, 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(if (shelfView == ShelfView.COVERS) "보유 목록" else "전체 목록", fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
        FilterChip(selected = shelfView == ShelfView.COVERS, onClick = { vm.setShelfView(ShelfView.COVERS) }, label = { Text("보유") })
        Spacer(Modifier.width(6.dp)); FilterChip(selected = shelfView == ShelfView.NUMBERS, onClick = { vm.setShelfView(ShelfView.NUMBERS) }, label = { Text("전체") })
    }
    if (shelfView == ShelfView.COVERS) {
        if (ownedUnits.isEmpty()) Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) { Text("아직 소장 중인 권이 없습니다", color = Muted) }
        else LazyVerticalGrid(columns = GridCells.Fixed(3), modifier = Modifier.weight(1f).fillMaxWidth(), contentPadding = PaddingValues(18.dp), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            items(ownedUnits, key = { it.id }) { unit -> CoverTile(unit, edition.issueMode) { enlargedUnit = unit } }
        }
    } else {
        LazyVerticalGrid(columns = GridCells.Fixed(5), modifier = Modifier.weight(1f).fillMaxWidth(), contentPadding = PaddingValues(18.dp), horizontalArrangement = Arrangement.spacedBy(9.dp), verticalArrangement = Arrangement.spacedBy(9.dp)) {
            items(units, key = { it.id }) { unit -> NumberTile(unit, edition.issueMode) { vm.setOwned(unit, !unit.owned) } }
        }
    }
    enlargedUnit?.let { unit ->
        Dialog(onDismissRequest = { enlargedUnit = null }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
            Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = .82f)).clickable { enlargedUnit = null }.padding(28.dp), contentAlignment = Alignment.Center) {
                Surface(Modifier.fillMaxWidth().aspectRatio(2f / 3f), shape = RoundedCornerShape(18.dp), color = Line) {
                    SmartCover(unit.coverUrl, unit.isbn, "${unit.number}${if (edition.issueMode) "호" else "권"} 표지 확대")
                }
            }
        }
    }
}

@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable private fun CoverTile(unit: UnitEntity, issueMode: Boolean, enlarge: () -> Unit) {
    Column(Modifier.combinedClickable(onClick = {}, onLongClick = enlarge), horizontalAlignment = Alignment.CenterHorizontally) {
        Surface(Modifier.fillMaxWidth().aspectRatio(2f / 3f), shape = RoundedCornerShape(12.dp), color = Line, border = BorderStroke(3.dp, Terracotta)) {
            Box(contentAlignment = Alignment.Center) {
                SmartCover(unit.coverUrl, unit.isbn, "${unit.number}${if (issueMode) "호" else "권"} 표지")
            }
        }
        Spacer(Modifier.height(5.dp)); Text("${unit.number}${if (issueMode) "호" else "권"}", style = MaterialTheme.typography.labelSmall)
    }
}

@Composable private fun SmartCover(storedUrl: String, isbn: String, description: String) {
    val candidates = remember(storedUrl, isbn) { buildList {
        if (storedUrl.isNotBlank() && !storedUrl.contains("image.yes24.com")) add(storedUrl)
        if (isbn.isNotBlank()) add("https://covers.openlibrary.org/b/isbn/$isbn-L.jpg?default=false")
    }.distinct() }
    var index by remember(storedUrl, isbn) { mutableIntStateOf(0) }
    if (index < candidates.size) AsyncImage(candidates[index], description, Modifier.fillMaxSize(), contentScale = ContentScale.Crop, onError = { index++ })
    else Box(Modifier.fillMaxSize().background(Line), contentAlignment = Alignment.Center) { Column(horizontalAlignment = Alignment.CenterHorizontally) { Text("표지 없음", color = Muted, style = MaterialTheme.typography.labelSmall); if (isbn.isNotBlank()) Text(isbn, color = Muted, style = MaterialTheme.typography.labelSmall) } }
}

@Composable private fun NumberTile(unit: UnitEntity, issueMode: Boolean, click: () -> Unit) {
    Surface(Modifier.fillMaxWidth().aspectRatio(1f).clickable(onClick = click), shape = RoundedCornerShape(12.dp), color = if (unit.owned) Terracotta else SurfaceWarm, border = if (unit.owned) null else BorderStroke(1.dp, Line)) {
        Box(contentAlignment = Alignment.Center) { Text("${unit.number}${if (issueMode) "호" else ""}", color = if (unit.owned) Color.White else Muted, fontWeight = if (unit.owned) FontWeight.Bold else FontWeight.Normal) }
    }
}
