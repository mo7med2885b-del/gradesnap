package com.gradesnap.app

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.animation.core.animateFloat
import androidx.compose.foundation.clickable
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.google.firebase.Firebase
import com.google.firebase.auth.auth
import com.google.firebase.firestore.MetadataChanges
import com.google.firebase.firestore.firestore
import com.google.firebase.remoteconfig.remoteConfig
import com.google.firebase.remoteconfig.remoteConfigSettings
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import java.io.File

// Same palette as the web app: light-blue page, white cards, dark frame, pastel accents.
private val InkDark = Color(0xFF0F1115)
private val Frame = Color(0xFF1C1C1E)
private val InkMuted = Color(0xFF6B7280)
private val PageBlue = Color(0xFFE7F0FB)
private val SteelBlue = Color(0xFF1F5685)
private val SteelSoft = Color(0xFFDCEBFB)
private val EmeraldTeal = Color(0xFF0D7A5F)
private val EmeraldSoft = Color(0xFFDFF1E3)
private val Lilac = Color(0xFFE7E0F7)
private val Cream = Color(0xFFF8F0D4)
private val FieldGrey = Color(0xFFF5F7FB)
private val SurfaceWhite = Color(0xFFFFFFFF)
private val Hairline = Color(0xFFE6E9EF)
private val WarnBg = Color(0xFFFFF5E1)
private val WarnText = Color(0xFF8A4B08)
private val CardShape = RoundedCornerShape(24.dp)
private val PillShape = RoundedCornerShape(999.dp)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Dark status/nav icons on the light-blue page.
        enableEdgeToEdge(
            statusBarStyle = androidx.activity.SystemBarStyle.light(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT),
            navigationBarStyle = androidx.activity.SystemBarStyle.light(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT)
        )
        setContent {
            MaterialTheme {
                AppRoot()
            }
        }
    }
}

private sealed interface Gate {
    data object Loading : Gate
    data object SignedOut : Gate
    data object Sample : Gate
    data class NeedsSetup(val email: String?) : Gate
    data class Ready(val data: TeacherClass) : Gate
}

/** Same gate as the web Root.tsx: onboarding, sample class, or the teacher's own class from Firestore. */
@Composable
private fun AppRoot() {
    var gate by remember { mutableStateOf<Gate>(Gate.Loading) }
    LaunchedEffect(Unit) {
        val user = Firebase.auth.currentUser
        gate = when {
            user == null -> Gate.SignedOut
            user.isAnonymous -> Gate.Sample
            else -> runCatching { TeacherRepo.load(user.uid) }.getOrNull()
                ?.let { Gate.Ready(it) } ?: Gate.NeedsSetup(user.email)
        }
    }
    val signOut = { Firebase.auth.signOut(); gate = Gate.SignedOut }
    when (val g = gate) {
        Gate.Loading -> Box(Modifier.fillMaxSize().background(PageBlue), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(color = InkDark)
        }
        Gate.SignedOut -> OnboardingScreen(null, onFinished = { gate = Gate.Ready(it) }, onSampleClass = { gate = Gate.Sample })
        is Gate.NeedsSetup -> OnboardingScreen(g.email ?: "", onFinished = { gate = Gate.Ready(it) }, onSampleClass = { gate = Gate.Sample })
        Gate.Sample -> GradeSnapAppScreen(null, signOut)
        is Gate.Ready -> GradeSnapAppScreen(g.data, signOut)
    }
}

private enum class AppTab { HOME, SNAP, STUDENTS, REPORTS, SUMMARY, ENGINE }

/** One page in a multi-photo grading batch. */
private data class BatchItem(
    val index: Int,
    val status: String, // Queued | Grading | Done | Failed
    val result: GradeResult? = null,
    val error: String? = null,
    val saved: Boolean = false,
    val thumb: androidx.compose.ui.graphics.ImageBitmap? = null,
    val startedAt: Long? = null
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun GradeSnapAppScreen(classData: TeacherClass?, onSignOut: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()

    var activeTab by remember { mutableStateOf(AppTab.SNAP) }
    var cloudOnly by remember { mutableStateOf(false) }
    var essayMode by remember { mutableStateOf(false) }
    var keySheet by remember { mutableStateOf(false) }
    val printCtx = androidx.compose.ui.platform.LocalContext.current
    var rubric by remember { mutableStateOf("") }
    var essays by remember { mutableStateOf<List<Pair<EssayResult?, String?>>>(emptyList()) }
    var essayPick by remember { mutableStateOf<Map<Int, String>>(emptyMap()) }
    var essaySaved by remember { mutableStateOf<Set<Int>>(emptySet()) }
    var batchUris by remember { mutableStateOf<List<Uri>>(emptyList()) }
    var cloudModel by remember { mutableStateOf("gemini-3.5-flash-lite") }
    val grader = remember(cloudModel) { HybridGrader(cloudModelName = cloudModel) }
    // The approved key (null = the built-in Quiz 1 key). An AI draft waits in keyDraft until approved.
    var savedKey by remember { mutableStateOf<SavedKey?>(null) }
    val answerKey = savedKey?.items ?: grader.defaultKey
    var keyDraft by remember { mutableStateOf<List<KeyItem>?>(null) }
    var keyDrafting by remember { mutableStateOf(false) }
    var keyError by remember { mutableStateOf<String?>(null) }

    var nanoStatus by remember { mutableStateOf("Checking...") }
    var nanoPromptDismissed by remember { mutableStateOf(false) }
    var nanoDownloading by remember { mutableStateOf(false) }
    var nanoDownloadError by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var errorMsg by remember { mutableStateOf<String?>(null) }
    var syncMsg by remember { mutableStateOf<String?>(null) }
    var result by remember { mutableStateOf<GradeResult?>(null) }
    // The teacher's flipped marks per page (key = batch index, or -1 for a single page).
    var overrides by remember { mutableStateOf<Map<Int, Map<String, Boolean>>>(emptyMap()) }
    var onDeviceCount by remember { mutableIntStateOf(0) }
    var cloudCount by remember { mutableIntStateOf(0) }
    // A real teacher's class comes from Firestore (same docs as the web). The demo class is local.
    var sampleRoster by remember { mutableStateOf(SAMPLE_ROSTER) }
    var baseStudents by remember { mutableStateOf(classData?.students ?: emptyList()) }
    val classTitle = classData?.profile?.className ?: "Grade 5 Maths · Room 3"

    // A class may already have a key: until we know, editing the sample key would overwrite it.
    var keyKnown by remember { mutableStateOf(classData == null) }
    // Offline with nothing cached: grading goes on, editing waits for the server.
    var keyCacheMiss by remember { mutableStateOf(false) }
    // Follow the class live: pages, students and sent reports are shared with the web app.
    var subs by remember { mutableStateOf<List<Map<String, Any?>>>(emptyList()) }
    var reports by remember { mutableStateOf<List<Map<String, Any?>>>(emptyList()) }
    DisposableEffect(classData?.profile?.classId) {
        val id = classData?.profile?.classId
        val cls = id?.let { Firebase.firestore.collection("classes").document(it) }
        val r1 = cls?.collection("submissions")?.addSnapshotListener { snap, _ ->
            subs = snap?.documents?.map { it.data ?: emptyMap() }?.sortedBy { (it["gradedAt"] as? Number)?.toLong() ?: 0L } ?: emptyList()
        }
        val r2 = cls?.collection("students")?.addSnapshotListener { snap, _ ->
            baseStudents = snap?.documents?.map { d ->
                RosterStudent(
                    id = d.id, firstName = d.getString("firstName").orEmpty(), lastName = d.getString("lastName").orEmpty(),
                    parentLanguage = d.getString("parentLanguage") ?: "English", avatar = d.getString("avatar")?.takeIf { it.isNotBlank() }
                )
            }?.sortedBy { it.firstName.lowercase() } ?: emptyList()
        }
        val r3 = cls?.collection("reports")?.addSnapshotListener { snap, _ -> reports = snap?.documents?.map { it.data ?: emptyMap() } ?: emptyList() }
        var firstKey = true
        var lastList: List<*>? = null
        // Metadata changes included: "the server says there is no key" may differ from the cache only in metadata.
        val r4 = cls?.collection("answerKey")?.document("current")?.addSnapshotListener(MetadataChanges.INCLUDE) { snap, e ->
            if (snap == null) {
                errorMsg = "Could not load your answer key: ${e?.message}"
                return@addSnapshotListener
            }
            if (snap.exists() || !snap.metadata.isFromCache) keyKnown = true else keyCacheMiss = true
            val list = snap.get("questions") as? List<*>
            // Skip echoes of this phone's own typing (and their later server confirmation), so the cursor never jumps.
            if (!firstKey && (snap.metadata.hasPendingWrites() || list == lastList)) {
                lastList = list
                return@addSnapshotListener
            }
            firstKey = false
            lastList = list
            savedKey = list?.let { SavedKey(keyFromList(it.filterIsInstance<Map<*, *>>()), snap.getString("source") ?: "teacher") }
        }
        onDispose { r1?.remove(); r2?.remove(); r3?.remove(); r4?.remove() }
    }
    val derivedRoster = remember(baseStudents, subs) { buildRoster(baseStudents, subs) }
    val roster = if (classData != null) derivedRoster else sampleRoster

    fun storeKey(items: List<KeyItem>, source: String) {
        val next = SavedKey(items, source)
        savedKey = next
        val classId = classData?.profile?.classId ?: return
        Firebase.firestore.collection("classes").document(classId).collection("answerKey").document("current")
            .set(keyToMap(next)).addOnFailureListener { keyError = "Could not save the key: ${it.message}" }
    }

    var studentDialog by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf<StudentSummary?>(null) }

    fun saveStudentDoc(s: StudentSummary?, first: String, last: String, lang: String, avatar: String) {
        val id = s?.id ?: "s" + System.currentTimeMillis().toString(36)
        val classId = classData?.profile?.classId
        if (classId != null) {
            Firebase.firestore.collection("classes").document(classId).collection("students").document(id)
                .set(mapOf("firstName" to first, "lastName" to last, "parentLanguage" to lang, "avatar" to avatar), com.google.firebase.firestore.SetOptions.merge())
        } else {
            val updated = StudentSummary(id, "$first $last".trim(), lang, s?.scorePct ?: -1, avatar, first, last, s?.history ?: emptyList(), s?.mistakes ?: emptyList(), s?.skills ?: emptyMap())
            sampleRoster = if (sampleRoster.any { it.id == id }) sampleRoster.map { if (it.id == id) updated else it } else sampleRoster + updated
        }
    }

    fun removeStudent(s: StudentSummary) {
        val classId = classData?.profile?.classId
        if (classId != null) Firebase.firestore.collection("classes").document(classId).collection("students").document(s.id).delete()
        else sampleRoster = sampleRoster.filter { it.id != s.id }
    }
    var pendingPhotoUri by remember { mutableStateOf<Uri?>(null) }
    var batch by remember { mutableStateOf<List<BatchItem>>(emptyList()) }
    var selectedBatchIndex by remember { mutableStateOf<Int?>(null) }
    var sheetIndex by remember { mutableStateOf<Int?>(null) }
    // Which student each graded page belongs to (key = batch index, or -1 for a single page).
    // Filled from the name on the page when it matches the roster; the teacher can always change it.
    var assignedStudent by remember { mutableStateOf<Map<Int, String>>(emptyMap()) }
    var pickerOpen by remember { mutableStateOf(false) }

    fun matchByName(name: String): StudentSummary? {
        // Ignore accents and case: "Chloé" on the page matches "Chloe" in the class.
        fun plain(s: String) = java.text.Normalizer.normalize(s, java.text.Normalizer.Form.NFD).replace(Regex("\\p{M}+"), "").trim().lowercase()
        val first = plain(name).split(" ").firstOrNull()?.takeIf { it.length >= 2 } ?: return null
        return roster.firstOrNull { plain(it.name).split(" ").first() == first }
    }

    fun studentFor(key: Int, r: GradeResult?): StudentSummary? =
        assignedStudent[key]?.let { id -> roster.firstOrNull { it.id == id } }
            ?: r?.let { matchByName(it.payload.studentName) }

    fun startNanoDownload() {
        if (nanoDownloading) return
        nanoDownloading = true
        nanoDownloadError = null
        nanoStatus = "Requesting download..."
        // Poll the real status too: AICore may download without emitting progress events.
        val poller = scope.launch {
            while (true) {
                kotlinx.coroutines.delay(5000)
                val st = runCatching { grader.checkOnDeviceStatus() }.getOrElse { "Err: ${it.message}" }
                android.util.Log.i("GradeSnapSpike", "poll status=$st")
                if (st.startsWith("AVAILABLE")) {
                    nanoStatus = st
                    nanoDownloading = false
                    nanoPromptDismissed = true
                    break
                }
                if (!nanoStatus.startsWith("Downloading")) nanoStatus = "$st (waiting...)"
            }
        }
        scope.launch {
            runCatching {
                grader.downloadOnDeviceModel().collect {
                    android.util.Log.i("GradeSnapSpike", "download: $it")
                    nanoStatus = it
                    if (it.startsWith("AVAILABLE")) {
                        nanoDownloading = false
                        nanoPromptDismissed = true
                        poller.cancel()
                    } else if (it.startsWith("Download failed")) {
                        nanoDownloadError = it
                        nanoDownloading = false
                        poller.cancel()
                    }
                }
            }.onFailure {
                android.util.Log.e("GradeSnapSpike", "download failed", it)
                nanoDownloadError = it.message ?: "Download failed"
                nanoStatus = "Download error: ${it.message}"
                nanoDownloading = false
                poller.cancel()
            }
        }
    }

    LaunchedEffect(Unit) {
        // Sign-in now happens in onboarding (AppRoot); this screen always has a user.
        runCatching {
            val rc = Firebase.remoteConfig
            rc.setConfigSettingsAsync(remoteConfigSettings { minimumFetchIntervalInSeconds = 10 }).await()
            rc.setDefaultsAsync(mapOf("cloud_model" to "gemini-3.5-flash-lite")).await()
            rc.fetchAndActivate().await()
            val fetched = rc.getString("cloud_model")
            if (fetched.isNotBlank()) cloudModel = fetched
        }
        nanoStatus = runCatching { grader.checkOnDeviceStatus() }
            .getOrElse { "Unavailable" }
    }

    fun decodeUri(uri: Uri): Bitmap {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            ImageDecoder.decodeBitmap(ImageDecoder.createSource(ctx.contentResolver, uri))
                .copy(Bitmap.Config.ARGB_8888, false)
        } else {
            @Suppress("DEPRECATION")
            MediaStore.Images.Media.getBitmap(ctx.contentResolver, uri)
        }
    }

    fun gradeBitmap(bmp: Bitmap) {
        scope.launch {
            busy = true
            errorMsg = null
            syncMsg = null
            overrides = emptyMap()
            selectedBatchIndex = null
            assignedStudent = assignedStudent - (-1)
            runCatching { grader.gradeBitmap(bmp, key = usableKey(answerKey), forceCloud = cloudOnly, roster = roster.map { it.name }) }
                .onSuccess { res ->
                    result = res
                    if (res.engine == "on-device") onDeviceCount++ else cloudCount++
                    activeTab = AppTab.SNAP
                }
                .onFailure { errorMsg = it.message ?: it.toString() }
            busy = false
        }
    }

    fun updateBatch(i: Int, f: (BatchItem) -> BatchItem) {
        batch = batch.map { if (it.index == i) f(it) else it }
    }

    /** Same as the web's retry button: grade one failed page again. */
    fun retryPage(i: Int) {
        val uri = batchUris.getOrNull(i) ?: return
        scope.launch {
            updateBatch(i) { it.copy(status = "Grading", error = null, startedAt = System.currentTimeMillis()) }
            runCatching {
                val bmp = withContext(Dispatchers.IO) { decodeUri(uri) }
                grader.gradeBitmap(bmp, key = usableKey(answerKey), forceCloud = cloudOnly, roster = roster.map { it.name })
            }.onSuccess { res ->
                if (res.engine == "on-device") onDeviceCount++ else cloudCount++
                updateBatch(i) { it.copy(status = "Done", result = res) }
                if (result == null) { result = res; selectedBatchIndex = i }
            }.onFailure { e -> updateBatch(i) { it.copy(status = "Failed", error = e.message ?: e.toString()) } }
        }
    }

    /** Saves an essay grade in the same shape the web writes. */
    fun saveEssay(i: Int, r: EssayResult, st: StudentSummary) {
        val classId = classData?.profile?.classId
        if (classId != null) {
            Firebase.firestore.collection("classes").document(classId).collection("submissions").document().set(
                mapOf(
                    "studentId" to st.id, "studentName" to st.name, "title" to "Essay",
                    "score" to r.score, "maxScore" to 10, "pct" to r.score * 10,
                    "engine" to "cloud", "gradedAt" to System.currentTimeMillis(), "source" to "android",
                    "answers" to r.improvements.mapIndexed { n, imp ->
                        mapOf(
                            "id" to "E${n + 1}", "studentAnswer" to "Needs revision", "correct" to false,
                            "confidence" to "high", "skillCode" to r.topic.take(12).ifBlank { "ESSAY" }, "expected" to imp
                        )
                    }
                )
            )
        }
        essaySaved = essaySaved + i
    }

    /**
     * Grades many photos. Nano takes one image per request and the phone has one Nano,
     * so on-device pages run one after another; cloud pages run up to 4 at a time.
     */
    fun gradeMany(uris: List<Uri>) {
        if (uris.isEmpty()) return
        if (essayMode) {
            scope.launch {
                busy = true; errorMsg = null
                essays = uris.map { null to null }
                essayPick = emptyMap(); essaySaved = emptySet()
                uris.forEachIndexed { i, uri ->
                    val out = runCatching { gradeEssay(withContext(Dispatchers.IO) { decodeUri(uri) }, cloudModel, rubric) }
                    essays = essays.toMutableList().also { it[i] = out.getOrNull() to out.exceptionOrNull()?.let { e -> friendly(e) } }
                }
                busy = false
            }
            return
        }
        scope.launch {
            busy = true
            errorMsg = null
            syncMsg = null
            overrides = emptyMap()
            result = null
            selectedBatchIndex = null
            assignedStudent = emptyMap()
            activeTab = AppTab.SNAP
            batch = uris.indices.map { BatchItem(it, "Queued") }
            batchUris = uris
            // Small previews first, so the teacher sees every page in the queue right away.
            uris.forEachIndexed { i, uri ->
                val thumb = withContext(Dispatchers.IO) {
                    runCatching {
                        val full = decodeUri(uri)
                        val h = 240
                        val w = (full.width * h / full.height.coerceAtLeast(1)).coerceAtLeast(1)
                        Bitmap.createScaledBitmap(full, w, h, true).asImageBitmap()
                    }.getOrNull()
                }
                updateBatch(i) { it.copy(thumb = thumb) }
            }
            val parallel = if (!cloudOnly && nanoStatus.startsWith("AVAILABLE")) 1 else 2
            val gate = Semaphore(parallel)
            uris.mapIndexed { i, uri ->
                async {
                    gate.withPermit {
                        updateBatch(i) { it.copy(status = "Grading", startedAt = System.currentTimeMillis()) }
                        runCatching {
                            val bmp = withContext(Dispatchers.IO) { decodeUri(uri) }
                            grader.gradeBitmap(bmp, key = usableKey(answerKey), forceCloud = cloudOnly, roster = roster.map { it.name })
                        }.onSuccess { res ->
                            if (res.engine == "on-device") onDeviceCount++ else cloudCount++
                            updateBatch(i) { it.copy(status = "Done", result = res) }
                            if (result == null) { result = res; selectedBatchIndex = i }
                        }.onFailure { e ->
                            updateBatch(i) { it.copy(status = "Failed", error = e.message ?: e.toString()) }
                        }
                    }
                }
            }.awaitAll()
            busy = false
            activeTab = AppTab.SNAP
        }
    }

    // Full-resolution camera capture via FileProvider (never blurry thumbnails)
    val fullResCameraLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.TakePicture()
    ) { saved ->
        val uri = pendingPhotoUri
        if (saved && uri != null) gradeMany(listOf(uri))
    }

    fun startFullResCamera() {
        val dir = File(ctx.cacheDir, "captures").apply { mkdirs() }
        val file = File(dir, "sheet_${System.currentTimeMillis()}.jpg")
        val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", file)
        pendingPhotoUri = uri
        fullResCameraLauncher.launch(uri)
    }

    val cameraPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) startFullResCamera()
        else errorMsg = "Camera permission is required to snap worksheets."
    }

    fun launchCameraWithPermission() {
        val granted = ContextCompat.checkSelfPermission(ctx, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        if (granted) startFullResCamera()
        else cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
    }

    // Pick as many worksheet photos as you like; one photo grades straight away, several become a batch.
    val galleryLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.GetMultipleContents()
    ) { uris: List<Uri> -> gradeMany(uris) }

    /** Turns photos of a blank worksheet into a draft key for the teacher to check. */
    fun draftKeyFrom(uris: List<Uri>) {
        if (uris.isEmpty()) return
        keyDrafting = true
        keyError = null
        scope.launch {
            runCatching {
                val pages = withContext(Dispatchers.IO) { uris.take(4).map { decodeUri(it) } }
                draftAnswerKey(pages, cloudModel)
            }.onSuccess { keyDraft = it }
                .onFailure { keyError = "Could not draft the key: ${it.message ?: it}" }
            keyDrafting = false
        }
    }
    var keyPhotoUri by remember { mutableStateOf<Uri?>(null) }
    val keyCameraLauncher = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { saved ->
        val uri = keyPhotoUri
        if (saved && uri != null) draftKeyFrom(listOf(uri))
    }
    fun startKeyCamera() {
        val dir = File(ctx.cacheDir, "captures").apply { mkdirs() }
        val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", File(dir, "key_${System.currentTimeMillis()}.jpg"))
        keyPhotoUri = uri
        keyCameraLauncher.launch(uri)
    }
    val keyPermissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) startKeyCamera() else keyError = "Camera permission is required to snap the worksheet."
    }
    val keyGalleryLauncher = rememberLauncherForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris: List<Uri> -> draftKeyFrom(uris) }

    /** Returns false (and shows why) when the page has no student yet. */
    fun saveSubmissionToFirestore(
        r: GradeResult,
        key: Int = selectedBatchIndex ?: -1,
        announce: Boolean = true
    ): Boolean {
        val matched = studentFor(key, r) ?: run {
            errorMsg = "Choose which student this page belongs to, then save."
            return false
        }
        val answerOverrides = overrides[key].orEmpty()
        // Marked here so the card's Save and Save all cannot both write the same page.
        updateBatch(key) { it.copy(saved = true) }
        scope.launch {
            val uid = Firebase.auth.currentUser?.uid ?: "guest"
            val keyById = r.key.associateBy { it.id }
            // Ratings are recorded on screen, never marked: left out, as the web does.
            val finalAnswers = r.payload.answers.filter { it.graded }.map { a ->
                val corr = answerOverrides[a.id] ?: a.correct
                mapOf(
                    "id" to a.id,
                    "studentAnswer" to a.studentAnswer,
                    "correct" to corr,
                    "confidence" to a.confidence,
                    "skillCode" to (keyById[a.id]?.skill ?: "GEN"),
                    "expected" to (keyById[a.id]?.answer ?: "")
                )
            }
            val finalScore = r.scoreWith(answerOverrides)
            val pct = (finalScore * 100 / maxOf(1, r.maxScore)).toInt()
            val scoreText = "${fmtScore(finalScore)}/${r.maxScore}"

            if (classData == null) {
                sampleRoster = sampleRoster.map {
                    if (it.id == matched.id) it.copy(scorePct = pct, history = it.history + HistoryPt(pct, System.currentTimeMillis(), "Worksheet", r.engine, scoreText)) else it
                }
            }

            // Same document the web app writes: classes/{classId}/submissions. Guests keep a private copy.
            val data = mapOf(
                "studentId" to matched.id,
                "studentName" to matched.name,
                "title" to "Worksheet",
                "score" to finalScore,
                "maxScore" to r.maxScore,
                "pct" to pct,
                "engine" to r.engine,
                "answers" to finalAnswers,
                "gradedAt" to System.currentTimeMillis(),
                "source" to "android"
            )
            val col = if (classData != null)
                Firebase.firestore.collection("classes").document(classData.profile.classId).collection("submissions")
            else
                Firebase.firestore.collection("teachers").document(uid).collection("submissions")
            // Not awaited: offline writes queue on the phone and sync later.
            col.document().set(data).addOnFailureListener { e ->
                errorMsg = "Could not save: ${e.message}"
                updateBatch(key) { if (it.result === r) it.copy(saved = false) else it }
            }
            if (announce) syncMsg = "Saved ${matched.name} · $scoreText"
        }
        return true
    }

    if (studentDialog) {
        StudentDialog(
            initial = editing,
            usedAvatars = roster.map { it.avatar },
            defaultLang = classData?.profile?.defaultParentLanguage ?: "English",
            onSave = { first, last, lang, avatar, _ -> saveStudentDoc(editing, first, last, lang, avatar); studentDialog = false; editing = null },
            onDismiss = { studentDialog = false; editing = null }
        )
    }

    // Tapping a graded page opens its answers.
    val sheetItem = batch.firstOrNull { it.index == sheetIndex }
    val sheetResult = sheetItem?.result
    if (sheetItem != null && sheetResult != null) {
        val photo by androidx.compose.runtime.produceState<Bitmap?>(null, sheetItem.index, batchUris) {
            value = withContext(Dispatchers.IO) { batchUris.getOrNull(sheetItem.index)?.let { runCatching { decodeUri(it) }.getOrNull() } }
        }
        ModalBottomSheet(
            onDismissRequest = { sheetIndex = null }, containerColor = Color.White,
            sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ) {
            Column(Modifier.fillMaxWidth().verticalScroll(androidx.compose.foundation.rememberScrollState()).padding(horizontal = 20.dp).padding(bottom = 32.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(studentFor(sheetItem.index, sheetResult)?.name ?: "Page ${sheetItem.index + 1}", fontSize = 20.sp, fontWeight = FontWeight.ExtraBold, color = InkDark)
                        Text(if (sheetResult.engine == "on-device") "Graded on this phone" else "Graded in the cloud", fontSize = 12.5.sp, color = InkMuted)
                        sheetResult.escalation?.let { Text("Nano tried first: $it", fontSize = 12.sp, color = SteelBlue, fontWeight = FontWeight.SemiBold) }
                    }
                    Text("${fmtScore(sheetResult.scoreWith(overrides[sheetItem.index].orEmpty()))}/${sheetResult.maxScore}", fontSize = 24.sp, fontWeight = FontWeight.ExtraBold, color = InkDark)
                }
                photo?.let { bmp ->
                    androidx.compose.foundation.Image(
                        bitmap = bmp.asImageBitmap(), contentDescription = "Original page",
                        contentScale = androidx.compose.ui.layout.ContentScale.FillWidth,
                        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).border(1.dp, Hairline, RoundedCornerShape(16.dp))
                    )
                }
                sheetResult.payload.answers.forEach { a0 ->
                    val mark = overrides[sheetItem.index]?.get(a0.id) ?: a0.correct
                    val a = a0.copy(correct = mark)
                    val exp = sheetResult.key.firstOrNull { it.id == a.id }?.answer
                    Row(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(if (a.correct) EmeraldSoft else WarnBg).padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("${a.id} · ${a.studentAnswer.ifBlank { "blank" }}" + (if (!a.correct && exp != null) "  (expected $exp)" else "") + (if (a.correct != a0.correct) "  · changed by you" else ""), fontSize = 13.5.sp, color = InkDark, modifier = Modifier.weight(1f))
                        Icon(if (a.correct) Icons.Rounded.CheckCircle else Icons.Rounded.Cancel, contentDescription = null, tint = if (a.correct) EmeraldTeal else Color(0xFFB42318), modifier = Modifier.size(18.dp))
                    }
                }
            }
        }
    }

    if (!nanoPromptDismissed && (nanoStatus == "DOWNLOADABLE" || nanoDownloading)) {
        AlertDialog(
            onDismissRequest = { nanoPromptDismissed = true },
            containerColor = SurfaceWhite,
            icon = { Icon(Icons.Rounded.Memory, contentDescription = null, tint = EmeraldTeal) },
            title = { Text("Download Gemini Nano", fontWeight = FontWeight.Bold, color = InkDark) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(
                        "In order to use GradeSnap for free and offline on this phone, download Gemini Nano once. Student worksheet photos stay on your device.",
                        fontSize = 14.sp,
                        color = InkMuted
                    )
                    if (nanoDownloading) {
                        LinearProgressIndicator(
                            modifier = Modifier.fillMaxWidth().clip(PillShape),
                            color = EmeraldTeal,
                            trackColor = EmeraldSoft
                        )
                        Text(nanoStatus, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = InkDark)
                    }
                    nanoDownloadError?.let { err ->
                        Text(err, fontSize = 12.5.sp, color = Color(0xFFB42318))
                    }
                }
            },
            confirmButton = {
                if (nanoDownloading) {
                    TextButton(onClick = { nanoPromptDismissed = true }) {
                        Text("Hide (continues in background)", color = InkDark)
                    }
                } else {
                    Button(
                        onClick = { startNanoDownload() },
                        shape = PillShape,
                        colors = ButtonDefaults.buttonColors(containerColor = EmeraldTeal)
                    ) { Text("Download Gemini Nano") }
                }
            },
            dismissButton = {
                if (!nanoDownloading) {
                    TextButton(onClick = { nanoPromptDismissed = true }) {
                        Text("Not now", color = InkMuted)
                    }
                }
            }
        )
    }

    val bgBrush = Brush.verticalGradient(colors = listOf(PageBlue, Color(0xFFEFF5FC)))

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(bgBrush)
            .statusBarsPadding()
            .navigationBarsPadding()
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = 18.dp, vertical = 14.dp)
                .padding(bottom = 86.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            // Editorial Top Bar
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    androidx.compose.foundation.Image(
                        painter = androidx.compose.ui.res.painterResource(R.drawable.logo_mark),
                        contentDescription = "GradeSnap",
                        modifier = Modifier.size(42.dp).clip(RoundedCornerShape(13.dp))
                    )
                    Column {
                        Text("GradeSnap", fontSize = 18.sp, fontWeight = FontWeight.ExtraBold, color = InkDark)
                        Text(classTitle, fontSize = 12.sp, color = InkMuted, maxLines = 1)
                    }
                }

                val isNanoReady = nanoStatus.startsWith("AVAILABLE")
                val isNanoDownloading = nanoDownloading || nanoStatus.startsWith("Downloading") || nanoStatus.startsWith("DOWNLOADING")
                Surface(
                    shape = PillShape,
                    color = if (isNanoReady) EmeraldSoft else SteelSoft
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 11.dp, vertical = 5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp)
                    ) {
                        Icon(
                            if (isNanoReady || isNanoDownloading) Icons.Rounded.Memory else Icons.Rounded.Cloud,
                            contentDescription = null,
                            tint = if (isNanoReady) EmeraldTeal else SteelBlue,
                            modifier = Modifier.size(14.dp)
                        )
                        Text(
                            when {
                                isNanoReady -> "Nano Ready"
                                isNanoDownloading -> "Downloading Nano…"
                                else -> "Cloud Hybrid"
                            },
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                            color = if (isNanoReady) EmeraldTeal else SteelBlue
                        )
                    }
                }
            }

            when (activeTab) {
                AppTab.HOME -> {
                    // Same sections as the web "Overview", stacked for a phone.
                    val graded = roster.filter { it.scorePct >= 0 }
                    val classAvg = if (graded.isEmpty()) 0 else graded.map { it.scorePct }.average().toInt()
                    val needHelp = graded.filter { it.scorePct < 70 }.sortedBy { it.scorePct }
                    val onDeviceShown = if (classData != null) subs.count { it["engine"] == "on-device" } else onDeviceCount
                    // Skills come from the saved pages (shared with the web); the sample class uses fixed demo values.
                    val skillStats: List<Pair<String, Int>> = if (classData != null) {
                        val t = mutableMapOf<String, IntArray>()
                        subs.filter { it["title"] != "Essay" }.forEach { s ->
                            @Suppress("UNCHECKED_CAST")
                            (s["answers"] as? List<Map<String, Any?>>)?.forEach { a ->
                                val code = (a["skillCode"] as? String) ?: "GEN"
                                val c = t.getOrPut(code) { IntArray(2) }
                                c[1]++; if (a["correct"] == true) c[0]++
                            }
                        }
                        t.map { (k, v) -> k to (v[0] * 100 / maxOf(1, v[1])) }
                    } else listOf("M5.MUL" to 84, "M5.DIV" to 77, "M5.FRC" to 55, "M5.DEC" to 65)
                    Column(
                        Modifier.weight(1f).verticalScroll(androidx.compose.foundation.rememberScrollState()),
                        verticalArrangement = Arrangement.spacedBy(14.dp)
                    ) {
                        Text("Overview", fontSize = 28.sp, fontWeight = FontWeight.ExtraBold, color = InkDark)

                        Surface(shape = CardShape, color = Frame, modifier = Modifier.fillMaxWidth()) {
                            Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(
                                        "Grade on the device. Tell every parent.",
                                        color = Color.White, fontSize = 19.sp, fontWeight = FontWeight.ExtraBold,
                                        lineHeight = 24.sp, modifier = Modifier.weight(1f)
                                    )
                                    androidx.compose.foundation.Image(
                                        painter = androidx.compose.ui.res.painterResource(R.drawable.art_grading),
                                        contentDescription = null,
                                        modifier = Modifier.size(104.dp).clip(RoundedCornerShape(20.dp))
                                    )
                                }
                                Button(
                                    onClick = { activeTab = AppTab.SNAP },
                                    shape = PillShape,
                                    colors = ButtonDefaults.buttonColors(containerColor = Cream, contentColor = Frame),
                                    modifier = Modifier.height(46.dp)
                                ) {
                                    Icon(Icons.Rounded.CameraAlt, contentDescription = null, modifier = Modifier.size(17.dp))
                                    Spacer(Modifier.width(6.dp))
                                    Text("Grade papers", fontWeight = FontWeight.Bold)
                                }
                            }
                        }

                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            MetricTile(Modifier.weight(1f), "Graded on-device", "$onDeviceShown", Icons.Rounded.Memory, EmeraldSoft)
                            MetricTile(Modifier.weight(1f), "Class average", if (graded.isEmpty()) "–" else "$classAvg%", Icons.Rounded.TrendingUp, Lilac)
                        }
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            MetricTile(Modifier.weight(1f), "Students", "${roster.size}", Icons.Rounded.Groups, Cream)
                            MetricTile(Modifier.weight(1f), "With grades", "${graded.size}", Icons.Rounded.CloudDone, SteelSoft)
                        }

                        if (graded.isEmpty()) {
                            Surface(shape = CardShape, color = SurfaceWhite, modifier = Modifier.fillMaxWidth()) {
                                Column(Modifier.fillMaxWidth().padding(28.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                    Icon(Icons.Rounded.DocumentScanner, contentDescription = null, tint = InkMuted, modifier = Modifier.size(30.dp))
                                    Text("No grades yet", fontWeight = FontWeight.Bold, fontSize = 16.sp, color = InkDark)
                                }
                            }
                        } else {
                            val trend = subs.sortedBy { (it["gradedAt"] as? Number)?.toLong() ?: 0L }
                                .mapNotNull { (it["pct"] as? Number)?.toInt() }
                                .chunked(maxOf(1, roster.size.coerceAtLeast(1) / 2)).map { it.average().toInt() }
                            if (trend.isNotEmpty()) ClassTrendCard(trend)
                            Surface(shape = CardShape, color = SurfaceWhite, modifier = Modifier.fillMaxWidth()) {
                                Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text("Skills", fontWeight = FontWeight.Bold, fontSize = 17.sp, color = InkDark, modifier = Modifier.weight(1f))
                                        Surface(shape = PillShape, color = FieldGrey) {
                                            Text("${skillStats.size}", Modifier.padding(horizontal = 10.dp, vertical = 4.dp), fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold, color = InkMuted)
                                        }
                                    }
                                    val tones = listOf(EmeraldTeal, SteelBlue, Frame, Color(0xFF3F6E95))
                                    skillStats.forEachIndexed { i, (code, pct) -> SkillBarRow(code, pct, tones[i % tones.size]) }
                                }
                            }

                            Surface(shape = CardShape, color = SurfaceWhite, modifier = Modifier.fillMaxWidth()) {
                                Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Icon(Icons.Rounded.WarningAmber, contentDescription = null, tint = WarnText, modifier = Modifier.size(18.dp))
                                        Spacer(Modifier.width(6.dp))
                                        Text("Needs attention", fontWeight = FontWeight.Bold, fontSize = 17.sp, color = InkDark, modifier = Modifier.weight(1f))
                                        Surface(shape = PillShape, color = SteelSoft, modifier = Modifier.clickable { activeTab = AppTab.STUDENTS }) {
                                            Text("All", Modifier.padding(horizontal = 14.dp, vertical = 6.dp), fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = SteelBlue)
                                        }
                                    }
                                    if (needHelp.isEmpty()) Text("Everyone is above 70%.", fontSize = 13.sp, color = InkMuted)
                                    needHelp.forEach { s -> StudentRow(s, onClick = { activeTab = AppTab.STUDENTS }) }
                                }
                            }
                        }
                        Spacer(Modifier.height(4.dp))
                    }
                }

                AppTab.SNAP -> {
                    Column(
                        Modifier.weight(1f).verticalScroll(androidx.compose.foundation.rememberScrollState()),
                        verticalArrangement = Arrangement.spacedBy(14.dp)
                    ) {
                    val compact = essayMode && essays.isNotEmpty()
                    if (!compact) Text("Grade Papers", fontSize = 28.sp, fontWeight = FontWeight.ExtraBold, color = InkDark)
                    if (keySheet) AnswerKeySheet(
                        key = keyDraft ?: answerKey,
                        status = savedKey?.let { (if (it.source == "ai") "AI draft you approved" else "Your key") + if (classData != null) ", saved to your class" else ", kept until the app closes" } ?: "Using the sample Quiz 1 key",
                        isDraft = keyDraft != null, drafting = keyDrafting, error = keyError,
                        onChange = { if (keyDraft != null) keyDraft = it else storeKey(it, savedKey?.source ?: "teacher") },
                        onSnap = {
                            if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) startKeyCamera()
                            else keyPermissionLauncher.launch(Manifest.permission.CAMERA)
                        },
                        onPick = { keyGalleryLauncher.launch("image/*") },
                        onApprove = { keyDraft?.let { storeKey(it, "ai") }; keyDraft = null },
                        onDiscard = { keyDraft = null },
                        onDismiss = { keySheet = false }
                    )
                    Surface(shape = CardShape, color = Frame, modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                            if (!compact) Column {
                                Text("Grade worksheets", color = Color.White, fontSize = 19.sp, fontWeight = FontWeight.ExtraBold)
                                Text(
                                    "Snap one page or pick many",
                                    color = Color(0xFFA1A1AA), fontSize = 12.5.sp
                                )
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                listOf(false to "Worksheet", true to "Essay").forEach { (e, label) ->
                                    Surface(
                                        shape = PillShape, color = if (essayMode == e) Cream else Color(0xFF3A3A3C),
                                        modifier = Modifier.clickable(enabled = !busy) { essayMode = e; if (e) cloudOnly = true }
                                    ) {
                                        Text(label, Modifier.padding(horizontal = 16.dp, vertical = 7.dp), fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = if (essayMode == e) Frame else Color(0xFFD4D4D8))
                                    }
                                }
                            }
                            if (essayMode && !compact) OutlinedTextField(
                                value = rubric, onValueChange = { rubric = it }, singleLine = true,
                                placeholder = { Text("Topic or rubric (optional)", color = Color(0xFFA1A1AA)) },
                                shape = PillShape, modifier = Modifier.fillMaxWidth(),
                                colors = OutlinedTextFieldDefaults.colors(focusedTextColor = Color.White, unfocusedTextColor = Color.White, focusedBorderColor = Color.White, unfocusedBorderColor = Color(0xFF3A3A3C))
                            )
                            if (!essayMode) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Surface(shape = PillShape, color = Color(0xFF3A3A3C), modifier = Modifier.clickable(enabled = !busy) { printWorksheet(printCtx) }) {
                                    Icon(Icons.Rounded.Print, contentDescription = "Print sheet", tint = Color(0xFFD4D4D8), modifier = Modifier.padding(horizontal = 14.dp, vertical = 7.dp).size(20.dp))
                                }
                                Surface(shape = PillShape, color = Color(0xFF3A3A3C), modifier = Modifier.clickable(enabled = !busy && keyKnown) { keySheet = true }) {
                                    Text(if (keyKnown) "Key ${answerKey.size}" else "Key …",Modifier.padding(horizontal = 16.dp, vertical = 7.dp), fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = Color(0xFFD4D4D8))
                                }
                                listOf(false to "Auto", true to "Cloud").forEach { (c, label) ->
                                    Surface(
                                        shape = PillShape, color = if (cloudOnly == c) Color.White else Color(0xFF3A3A3C),
                                        modifier = Modifier.clickable(enabled = !busy) { cloudOnly = c }
                                    ) {
                                        Text(label, Modifier.padding(horizontal = 16.dp, vertical = 7.dp), fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = if (cloudOnly == c) Frame else Color(0xFFD4D4D8))
                                    }
                                }
                            }
                            // Essays do not use the key.
                            val canGrade = !busy && (essayMode || keyKnown || keyCacheMiss)
                            if (!essayMode && !keyKnown) Text(
                                if (keyCacheMiss) "Your class key is not on this phone: marking with the sample key. Connect to edit it." else "Loading your answer key…",
                                color = Color(0xFFD4D4D8), fontSize = 12.5.sp
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                Button(
                                    onClick = { launchCameraWithPermission() },
                                    enabled = canGrade,
                                    shape = PillShape,
                                    colors = ButtonDefaults.buttonColors(containerColor = Cream, contentColor = Frame, disabledContainerColor = Color(0xFF3A3A3C), disabledContentColor = Color(0xFF8E8E93)),
                                    modifier = Modifier.weight(1f).height(48.dp)
                                ) {
                                    Icon(Icons.Rounded.CameraAlt, contentDescription = null, modifier = Modifier.size(18.dp))
                                    Spacer(Modifier.width(6.dp))
                                    Text("Snap", fontWeight = FontWeight.Bold)
                                }
                                Button(
                                    onClick = { galleryLauncher.launch("image/*") },
                                    enabled = canGrade,
                                    shape = PillShape,
                                    colors = ButtonDefaults.buttonColors(containerColor = EmeraldSoft, contentColor = Frame, disabledContainerColor = Color(0xFF3A3A3C), disabledContentColor = Color(0xFF8E8E93)),
                                    modifier = Modifier.weight(1f).height(48.dp)
                                ) {
                                    Icon(Icons.Rounded.PhotoLibrary, contentDescription = null, modifier = Modifier.size(18.dp))
                                    Spacer(Modifier.width(6.dp))
                                    Text("Photos", fontWeight = FontWeight.Bold)
                                }
                            }
                        }
                    }

                    errorMsg?.let {
                        Surface(shape = RoundedCornerShape(12.dp), color = Color(0xFFFEF2F2), modifier = Modifier.fillMaxWidth()) {
                            Text(it, color = Color(0xFF991B1B), fontSize = 12.5.sp, modifier = Modifier.padding(12.dp))
                        }
                    }

                    syncMsg?.let {
                        Surface(shape = RoundedCornerShape(12.dp), color = EmeraldSoft, border = BorderStroke(1.dp, Color(0xFFB8EBD5)), modifier = Modifier.fillMaxWidth()) {
                            Row(Modifier.padding(10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                Icon(Icons.Rounded.CheckCircle, contentDescription = null, tint = EmeraldTeal, modifier = Modifier.size(16.dp))
                                Text(it, color = EmeraldTeal, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                            }
                        }
                    }

                    if (!essayMode && batch.isNotEmpty()) {
                        BatchProgressCard(
                            batch = batch,
                            overrides = overrides,
                            selectedIndex = selectedBatchIndex,
                            onDevice = !cloudOnly && nanoStatus.startsWith("AVAILABLE"),
                            busy = busy,
                            onSelect = onSelect@{ item ->
                                if (item.status == "Failed") { retryPage(item.index); return@onSelect }
                                sheetIndex = item.index
                                if (item.index != selectedBatchIndex) {
                                    result = item.result
                                    selectedBatchIndex = item.index
                                }
                            },
                            trailing = {
                                if (batch.any { it.result != null && !it.saved }) {
                                    Button(
                                        onClick = {
                                            var savedNow = 0
                                            var missing = 0
                                            batch.filter { it.result != null && !it.saved }.forEach { item ->
                                                if (studentFor(item.index, item.result) == null) { missing++; return@forEach }
                                                if (saveSubmissionToFirestore(item.result!!, item.index, announce = false)) savedNow++
                                            }
                                            syncMsg = if (savedNow > 0) "Saved $savedNow ${if (savedNow == 1) "page" else "pages"}" else null
                                            errorMsg = if (missing > 0) "$missing page(s) need a student: tap the page, then choose." else null
                                        },
                                        shape = PillShape,
                                        colors = ButtonDefaults.buttonColors(containerColor = InkDark),
                                        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp)
                                    ) {
                                        Icon(Icons.Rounded.Save, contentDescription = null, modifier = Modifier.size(15.dp))
                                        Spacer(Modifier.width(5.dp))
                                        Text(if (batch.size > 1) "Save all" else "Save", fontSize = 12.5.sp, fontWeight = FontWeight.Bold)
                                    }
                                }
                            }
                        )
                    }

                    if (essayMode && essays.isNotEmpty()) {
                        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                            essays.forEachIndexed { i, (r, e) ->
                                val picked = essayPick[i]?.let { id -> roster.firstOrNull { it.id == id } }
                                    ?: r?.studentName?.takeIf { it.isNotBlank() }?.let { matchByName(it) }
                                EssayCard(
                                    r, e, i + 1, roster, picked, saved = i in essaySaved,
                                    onPick = { essayPick = essayPick + (i to it.id) },
                                    onSave = { if (r != null && picked != null) saveEssay(i, r, picked) }
                                )
                            }
                        }
                    } else if (result == null && !busy && batch.isEmpty()) {
                        Surface(
                            shape = CardShape,
                            color = SurfaceWhite,
                            modifier = Modifier.fillMaxWidth().height(220.dp)
                        ) {
                            Column(
                                modifier = Modifier.fillMaxSize().padding(24.dp),
                                verticalArrangement = Arrangement.Center,
                                horizontalAlignment = Alignment.CenterHorizontally
                            ) {
                                Icon(Icons.Rounded.DocumentScanner, contentDescription = null, tint = SteelBlue, modifier = Modifier.size(44.dp))
                                Spacer(Modifier.height(10.dp))
                                Text("Ready to Grade", fontWeight = FontWeight.Bold, fontSize = 16.sp, color = InkDark)
                                Spacer(Modifier.height(4.dp))
                                Text(
                                    "Add worksheets to grade",
                                    fontSize = 13.sp,
                                    color = InkMuted
                                )
                            }
                        }
                    }

                    result?.let { r ->
                        val isLocal = r.engine == "on-device"
                        val page = selectedBatchIndex ?: -1
                        val marks = overrides[page].orEmpty()
                        val saved = batch.any { it.index == page && it.saved }
                        Surface(
                            shape = CardShape,
                            color = SurfaceWhite,
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Surface(
                                        shape = RoundedCornerShape(999.dp),
                                        color = if (isLocal) EmeraldSoft else SteelSoft
                                    ) {
                                        Row(Modifier.padding(horizontal = 10.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                            Icon(
                                                if (isLocal) Icons.Rounded.Memory else Icons.Rounded.Cloud,
                                                contentDescription = null,
                                                tint = if (isLocal) EmeraldTeal else SteelBlue,
                                                modifier = Modifier.size(13.dp)
                                            )
                                            Text(
                                                if (isLocal) "On-device · Nano · \$0 (${r.latencyMs}ms)" else "Cloud · $cloudModel (${r.latencyMs}ms)",
                                                fontSize = 11.5.sp,
                                                fontWeight = FontWeight.Bold,
                                                color = if (isLocal) EmeraldTeal else SteelBlue
                                            )
                                        }
                                    }
                                    Text("${fmtScore(r.scoreWith(marks))}/${r.maxScore}",fontSize = 19.sp, fontWeight = FontWeight.ExtraBold, color = InkDark)
                                }
                                r.escalation?.let {
                                    Text("Nano tried first: $it", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = SteelBlue)
                                }

                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    val key = selectedBatchIndex ?: -1
                                    val student = studentFor(key, r)
                                    Column(Modifier.weight(1f)) {
                                        Box {
                                            Row(
                                                modifier = Modifier
                                                    .clip(RoundedCornerShape(10.dp))
                                                    .background(if (student == null) WarnBg else SteelSoft)
                                                    .clickable { pickerOpen = true }
                                                    .padding(horizontal = 10.dp, vertical = 6.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(6.dp)
                                            ) {
                                                Icon(Icons.Rounded.Person, contentDescription = null, tint = if (student == null) WarnText else SteelBlue, modifier = Modifier.size(16.dp))
                                                Text(
                                                    student?.name ?: "Choose student",
                                                    fontWeight = FontWeight.Bold, fontSize = 14.sp,
                                                    color = if (student == null) WarnText else InkDark
                                                )
                                                Icon(Icons.Rounded.ArrowDropDown, contentDescription = "Change student", tint = InkMuted, modifier = Modifier.size(18.dp))
                                            }
                                            DropdownMenu(expanded = pickerOpen, onDismissRequest = { pickerOpen = false }) {
                                                roster.forEach { s ->
                                                    DropdownMenuItem(
                                                        text = { Text(s.name) },
                                                        onClick = {
                                                            assignedStudent = assignedStudent + (key to s.id)
                                                            pickerOpen = false
                                                            errorMsg = null
                                                        }
                                                    )
                                                }
                                            }
                                        }
                                        Text(
                                            when {
                                                saved -> "Saved · marks are locked"
                                                assignedStudent[key] != null -> "Chosen by you · tap a row to override a mark"
                                                r.payload.studentName.isNotBlank() && student != null -> "Name read from page · tap to change"
                                                r.payload.studentName.isNotBlank() -> "Page says \"${r.payload.studentName}\" · not in roster, choose"
                                                else -> "No name on page · choose the student"
                                            },
                                            fontSize = 11.5.sp, color = InkMuted
                                        )
                                    }
                                    Button(
                                        onClick = { saveSubmissionToFirestore(r) },
                                        enabled = !saved,
                                        shape = PillShape,
                                        colors = ButtonDefaults.buttonColors(containerColor = EmeraldTeal),
                                        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp)
                                    ) {
                                        Icon(Icons.Rounded.Save, contentDescription = null, modifier = Modifier.size(15.dp))
                                        Spacer(Modifier.width(5.dp))
                                        Text(if (saved) "Saved" else "Save", fontSize = 12.5.sp, fontWeight = FontWeight.Bold)
                                    }
                                }

                                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    r.payload.answers.forEach { a ->
                                        val isCorrect = marks[a.id] ?: a.correct
                                        val lowConf = a.confidence != "high"
                                        val changed = isCorrect != a.correct
                                        Surface(
                                            shape = RoundedCornerShape(12.dp),
                                            color = if (lowConf) WarnBg else Color(0xFFF8FAFC),
                                            border = BorderStroke(1.dp, if (lowConf) Color(0xFFF5DCB0) else Hairline),
                                            modifier = Modifier.fillMaxWidth().clickable(enabled = !saved) {
                                                overrides = overrides + (page to (overrides[page].orEmpty() + (a.id to !isCorrect)))
                                            }
                                        ) {
                                            Row(
                                                Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                                                horizontalArrangement = Arrangement.SpaceBetween,
                                                verticalAlignment = Alignment.CenterVertically
                                            ) {
                                                Text(
                                                    "Q${a.id} · ${a.studentAnswer.ifBlank { "Blank" }}",
                                                    fontWeight = FontWeight.SemiBold,
                                                    color = InkDark,
                                                    fontSize = 14.sp
                                                )
                                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                                    if (lowConf) {
                                                        Icon(Icons.Rounded.WarningAmber, contentDescription = null, tint = WarnText, modifier = Modifier.size(16.dp))
                                                    }
                                                    Text(if (changed) "changed by you" else a.confidence, fontSize = 12.sp, fontWeight = if (changed) FontWeight.Bold else FontWeight.Normal, color = if (changed) WarnText else InkMuted)
                                                    Icon(
                                                        if (isCorrect) Icons.Rounded.CheckCircle else Icons.Rounded.Cancel,
                                                        contentDescription = null,
                                                        tint = if (isCorrect) EmeraldTeal else Color(0xFFDC2626),
                                                        modifier = Modifier.size(19.dp)
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    Spacer(Modifier.height(24.dp))
                    }
                }

                AppTab.STUDENTS -> {
                    StudentsScreen(
                        roster = roster,
                        reports = reports,
                        onAdd = { editing = null; studentDialog = true },
                        onEdit = { editing = it; studentDialog = true },
                        onRemove = { removeStudent(it) },
                        modifier = Modifier.weight(1f)
                    )
                }

                AppTab.REPORTS -> ReportsScreen(roster, classData?.profile?.classId, cloudModel, Modifier.weight(1f))
                AppTab.SUMMARY -> SummaryScreen(roster, cloudModel, Modifier.weight(1f))

                AppTab.ENGINE -> {
                    Text("Hybrid Engine", fontSize = 28.sp, fontWeight = FontWeight.ExtraBold, color = InkDark)
                    Surface(shape = CardShape, color = Frame, modifier = Modifier.fillMaxWidth()) {
                        Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(classData?.profile?.displayName ?: "Sample class", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                                Text(
                                    if (classData != null) "Same class on the web"
                                    else "Guest session · nothing is saved to an account",
                                    color = Color(0xFFA1A1AA), fontSize = 12.sp
                                )
                            }
                            Button(
                                onClick = onSignOut, shape = PillShape,
                                colors = ButtonDefaults.buttonColors(containerColor = Cream, contentColor = Frame),
                                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp)
                            ) {
                                Icon(Icons.Rounded.Logout, contentDescription = null, modifier = Modifier.size(15.dp))
                                Spacer(Modifier.width(5.dp))
                                Text(if (classData != null) "Sign out" else "Leave", fontSize = 13.sp, fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                    Surface(
                        shape = CardShape,
                        color = SurfaceWhite,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text("Nano", fontWeight = FontWeight.Bold, fontSize = 16.sp, color = InkDark)
                            Text(nanoStatus, fontSize = 13.5.sp, color = InkMuted)
                            Text("Cloud: $cloudModel", fontSize = 13.5.sp, color = InkMuted)
                            
                            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                Button(
                                    onClick = {
                                        scope.launch {
                                            nanoStatus = runCatching { grader.checkOnDeviceStatus() }.getOrElse { "Err: ${it.message}" }
                                        }
                                    },
                                    shape = PillShape,
                                    colors = ButtonDefaults.buttonColors(containerColor = InkDark)
                                ) { Text("Re-check Nano") }
                                if (nanoStatus == "DOWNLOADABLE" && !nanoDownloading) {
                                    Button(
                                        onClick = { startNanoDownload() },
                                        shape = PillShape,
                                        colors = ButtonDefaults.buttonColors(containerColor = EmeraldTeal)
                                    ) { Text("Download Nano") }
                                }
                            }
                        }
                    }
                }
            }
        }

        // Clean Floating Bottom Navigation Pill
        Box(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(bottom = 14.dp)
                .shadow(14.dp, PillShape)
                .clip(PillShape)
                .background(Frame)
                .padding(horizontal = 8.dp, vertical = 7.dp)
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                NavIconBtn(Icons.Rounded.Home, activeTab == AppTab.HOME) { activeTab = AppTab.HOME }
                NavIconBtn(Icons.Rounded.CameraAlt, activeTab == AppTab.SNAP) { activeTab = AppTab.SNAP }
                NavIconBtn(Icons.Rounded.Groups, activeTab == AppTab.STUDENTS) { activeTab = AppTab.STUDENTS }
                NavIconBtn(Icons.Rounded.RecordVoiceOver, activeTab == AppTab.REPORTS) { activeTab = AppTab.REPORTS }
                NavIconBtn(Icons.Rounded.BarChart, activeTab == AppTab.SUMMARY) { activeTab = AppTab.SUMMARY }
                NavIconBtn(Icons.Rounded.Memory, activeTab == AppTab.ENGINE) { activeTab = AppTab.ENGINE }
            }
        }
    }
}

/** Pastel stat tile, same as the web overview cards. */
@Composable
private fun MetricTile(
    modifier: Modifier,
    title: String,
    value: String,
    icon: ImageVector,
    bg: Color
) {
    Surface(modifier = modifier, shape = CardShape, color = bg) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(
                modifier = Modifier.size(36.dp).clip(RoundedCornerShape(12.dp)).background(SurfaceWhite),
                contentAlignment = Alignment.Center
            ) {
                Icon(icon, contentDescription = null, tint = InkDark, modifier = Modifier.size(18.dp))
            }
            Text(value, fontSize = 24.sp, fontWeight = FontWeight.ExtraBold, color = InkDark)
            Text(title, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = InkDark.copy(alpha = 0.65f))
        }
    }
}

/**
 * Live view of a grading batch: overall progress, the page being read (with a moving scan line over its photo),
 * real elapsed time and an estimate from this phone's own measured speed.
 */
@Composable
private fun BatchProgressCard(
    batch: List<BatchItem>,
    overrides: Map<Int, Map<String, Boolean>>,
    selectedIndex: Int?,
    onDevice: Boolean,
    busy: Boolean,
    onSelect: (BatchItem) -> Unit,
    trailing: @Composable () -> Unit
) {
    val done = batch.count { it.status == "Done" || it.status == "Failed" }
    val current = batch.firstOrNull { it.status == "Grading" }
    val measured = batch.mapNotNull { it.result?.latencyMs }
    val avgMs = if (measured.isNotEmpty()) measured.average().toLong() else if (onDevice) 13_000L else 8_000L

    // Ticks every 250 ms while busy so elapsed time and the bar move smoothly.
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(busy) {
        while (busy) { now = System.currentTimeMillis(); kotlinx.coroutines.delay(250) }
        now = System.currentTimeMillis()
    }
    val elapsedMs = current?.startedAt?.let { (now - it).coerceAtLeast(0) } ?: 0L
    val partial = if (current != null) (elapsedMs.toFloat() / avgMs).coerceIn(0f, 0.92f) else 0f
    val target = ((done + partial) / batch.size.coerceAtLeast(1)).coerceIn(0f, 1f)
    val progress by androidx.compose.animation.core.animateFloatAsState(target, label = "batchProgress")
    val remainingPages = batch.count { it.status == "Queued" } + (if (current != null) 1 else 0)
    val etaSec = ((remainingPages * avgMs - elapsedMs).coerceAtLeast(0) / 1000)

    Surface(shape = CardShape, color = SurfaceWhite, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Box(
                    Modifier.size(40.dp).clip(RoundedCornerShape(14.dp)).background(if (onDevice) Lilac else SteelSoft),
                    contentAlignment = Alignment.Center
                ) {
                    if (busy) PulsingIcon(if (onDevice) Icons.Rounded.Memory else Icons.Rounded.Cloud)
                    else Icon(Icons.Rounded.TaskAlt, contentDescription = null, tint = InkDark, modifier = Modifier.size(20.dp))
                }
                Column(Modifier.weight(1f)) {
                    Text(
                        if (busy && current != null) "Grading page ${current.index + 1} of ${batch.size}"
                        else "${batch.count { it.status == "Done" }} of ${batch.size} pages graded",
                        fontWeight = FontWeight.Bold, fontSize = 15.sp, color = InkDark
                    )
                    // Say where the finished pages were really graded, not where they were expected to be.
                    val engines = batch.mapNotNull { it.result?.engine }
                    val local = engines.count { it == "on-device" }
                    Text(
                        when {
                            engines.isEmpty() -> if (onDevice) "On this phone · \$0" else "Cloud"
                            local == engines.size -> "On this phone · \$0"
                            local == 0 -> "Cloud"
                            else -> "$local on this phone · ${engines.size - local} in the cloud"
                        },
                        fontSize = 12.sp, color = InkMuted
                    )
                }
                if (!busy) trailing()
            }

            // Overall progress
            Box(Modifier.fillMaxWidth().height(8.dp).clip(PillShape).background(FieldGrey)) {
                Box(Modifier.fillMaxWidth(progress).fillMaxHeight().clip(PillShape).background(InkDark))
            }

            if (busy && current != null) {
                val stage = when {
                    elapsedMs < 1_200 -> "Preparing the photo"
                    elapsedMs < avgMs * 0.85 -> "Reading the handwriting"
                    else -> "Matching answers to the key"
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text("$stage…", fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, color = InkDark)
                    Text(
                        "${elapsedMs / 1000}s",
                        fontSize = 12.5.sp, color = InkMuted
                    )
                }
            }

            // One thumbnail per page: dim = waiting, moving scan line = being read, badge = score
            androidx.compose.foundation.lazy.LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                items(batch.size) { i ->
                    val item = batch[i]
                    PageThumb(item, overrides[item.index].orEmpty(), selected = item.index == selectedIndex, onClick = { onSelect(item) })
                }
            }
        }
    }
}

@Composable
private fun PulsingIcon(icon: ImageVector) {
    val t = androidx.compose.animation.core.rememberInfiniteTransition(label = "pulse")
    val scale by t.animateFloat(
        initialValue = 0.85f, targetValue = 1.12f,
        animationSpec = androidx.compose.animation.core.infiniteRepeatable(
            androidx.compose.animation.core.tween(700), androidx.compose.animation.core.RepeatMode.Reverse
        ),
        label = "pulseScale"
    )
    Icon(
        icon, contentDescription = null, tint = InkDark,
        modifier = Modifier.size(20.dp).graphicsLayer(scaleX = scale, scaleY = scale)
    )
}

@Composable
private fun PageThumb(item: BatchItem, marks: Map<String, Boolean>, selected: Boolean, onClick: () -> Unit) {
    val shape = RoundedCornerShape(14.dp)
    val grading = item.status == "Grading"
    val t = androidx.compose.animation.core.rememberInfiniteTransition(label = "scan")
    val scan by t.animateFloat(
        initialValue = 0f, targetValue = 1f,
        animationSpec = androidx.compose.animation.core.infiniteRepeatable(
            androidx.compose.animation.core.tween(1400, easing = androidx.compose.animation.core.LinearEasing),
            androidx.compose.animation.core.RepeatMode.Reverse
        ),
        label = "scanLine"
    )
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(5.dp)) {
        Box(
            modifier = Modifier
                .size(width = 74.dp, height = 98.dp)
                .clip(shape)
                .background(FieldGrey)
                .border(
                    width = if (selected || grading) 2.dp else 1.dp,
                    color = when { grading -> EmeraldTeal; selected -> InkDark; else -> Hairline },
                    shape = shape
                )
                .clickable(enabled = item.result != null || item.status == "Failed", onClick = onClick)
        ) {
            item.thumb?.let {
                androidx.compose.foundation.Image(
                    bitmap = it, contentDescription = "Page ${item.index + 1}",
                    contentScale = androidx.compose.ui.layout.ContentScale.Crop,
                    modifier = Modifier.fillMaxSize()
                        .graphicsLayer(alpha = if (item.status == "Queued") 0.45f else 1f)
                )
            }
            if (grading) {
                // Scan line sweeping over the page while Nano reads it
                Box(
                    Modifier.fillMaxSize().drawWithContent {
                        drawContent()
                        val y = size.height * scan
                        drawRect(
                            brush = Brush.verticalGradient(
                                listOf(Color.Transparent, EmeraldTeal.copy(alpha = 0.28f)),
                                startY = y - 40f, endY = y
                            ),
                            topLeft = androidx.compose.ui.geometry.Offset(0f, (y - 40f).coerceAtLeast(0f)),
                            size = androidx.compose.ui.geometry.Size(size.width, 40f.coerceAtMost(y))
                        )
                        drawLine(EmeraldTeal, androidx.compose.ui.geometry.Offset(0f, y), androidx.compose.ui.geometry.Offset(size.width, y), strokeWidth = 4f)
                    }
                )
            }
            val r = item.result
            if (r != null) {
                Surface(
                    shape = PillShape, color = InkDark,
                    modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = 6.dp)
                ) {
                    Row(Modifier.padding(horizontal = 7.dp, vertical = 2.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                        Icon(if (r.engine == "on-device") Icons.Rounded.Memory else Icons.Rounded.Cloud, contentDescription = r.engine, tint = Cream, modifier = Modifier.size(11.dp))
                        Text("${fmtScore(r.scoreWith(marks))}/${r.maxScore}", color = Color.White,fontSize = 11.sp, fontWeight = FontWeight.Bold)
                    }
                }
            }
            if (item.status == "Failed") {
                Box(Modifier.fillMaxSize().background(Color(0xCCFDECEA)), contentAlignment = Alignment.Center) {
                    Icon(Icons.Rounded.Refresh, contentDescription = "Retry", tint = Color(0xFFB42318))
                }
            }
            if (item.saved) {
                Icon(
                    Icons.Rounded.CheckCircle, contentDescription = "Saved", tint = EmeraldTeal,
                    modifier = Modifier.align(Alignment.TopEnd).padding(4.dp).size(16.dp).clip(CircleShape).background(SurfaceWhite)
                )
            }
        }
        Text(
            when (item.status) {
                "Queued" -> "Waiting"
                "Grading" -> "Reading…"
                "Failed" -> "Retry"
                else -> "Page ${item.index + 1}"
            },
            fontSize = 11.sp, color = if (grading) EmeraldTeal else InkMuted, fontWeight = FontWeight.SemiBold
        )
    }
}

@Composable
private fun SkillBarRow(label: String, pct: Int, color: Color) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(label, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, color = InkDark)
            Text("$pct%", fontSize = 12.5.sp, fontWeight = FontWeight.Bold, color = color)
        }
        Box(
            modifier = Modifier.fillMaxWidth().height(7.dp).clip(RoundedCornerShape(999.dp)).background(Color(0xFFF1F5F9))
        ) {
            Box(
                modifier = Modifier.fillMaxWidth(pct / 100f).fillMaxHeight().clip(RoundedCornerShape(999.dp)).background(color)
            )
        }
    }
}

@Composable
private fun NavIconBtn(icon: ImageVector, selected: Boolean, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .size(44.dp)
            .clip(CircleShape)
            .background(if (selected) Cream else Color.Transparent)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center
    ) {
        Icon(
            icon,
            contentDescription = null,
            tint = if (selected) Frame else Color(0xFFA1A1AA),
            modifier = Modifier.size(21.dp)
        )
    }
}

/** Questions that can be marked. Fails loudly instead of silently marking against another key. */
private fun usableKey(key: List<KeyItem>): List<KeyItem> =
    key.filter { it.type == "rating" || it.answer.isNotBlank() }.ifEmpty { error("The answer key is empty. Add an answer first.") }
