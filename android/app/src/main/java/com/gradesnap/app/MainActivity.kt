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
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.ui.draw.shadow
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

private val InkDark = Color(0xFF111827)
private val InkMuted = Color(0xFF5B6778)
private val SteelBlue = Color(0xFF1F5685)
private val SteelSoft = Color(0xFFEEF4FA)
private val EmeraldTeal = Color(0xFF0D7A5F)
private val EmeraldSoft = Color(0xFFECFDF5)
private val SurfaceWhite = Color(0xFFFFFFFF)
private val Hairline = Color(0xFFE4EAF2)
private val WarnBg = Color(0xFFFFF8EB)
private val WarnText = Color(0xFF8A4B08)

private data class StudentSummary(
    val id: String,
    val name: String,
    val parentLang: String,
    val scorePct: Int
)

private val SAMPLE_ROSTER = listOf(
    StudentSummary("s01", "Amina Hassan", "Arabic", 80),
    StudentSummary("s02", "Mateo Rivera", "Spanish", 60),
    StudentSummary("s03", "Chloé Dubois", "French", 90),
    StudentSummary("s04", "Juma Ochieng", "Swahili", 50),
    StudentSummary("s05", "Priya Nair", "Hindi", 85),
    StudentSummary("s06", "Omar Kamel", "Arabic", 70),
    StudentSummary("s07", "Sofia Morales", "Spanish", 95),
    StudentSummary("s08", "Liam Carter", "English", 65),
    StudentSummary("s09", "Nadia Bennani", "French", 75),
    StudentSummary("s10", "Zainab Mwangi", "Swahili", 55)
)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme {
                GradeSnapAppScreen()
            }
        }
    }
}

private enum class AppTab { HOME, SNAP, STUDENTS, ENGINE }

/** One page in a multi-photo grading batch. */
private data class BatchItem(
    val index: Int,
    val status: String, // Queued | Grading | Done | Failed
    val result: GradeResult? = null,
    val error: String? = null,
    val saved: Boolean = false
)

@Composable
fun GradeSnapAppScreen() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()

    var activeTab by remember { mutableStateOf(AppTab.SNAP) }
    var cloudModel by remember { mutableStateOf("gemini-3.5-flash-lite") }
    val grader = remember(cloudModel) { HybridGrader(cloudModelName = cloudModel) }

    var nanoStatus by remember { mutableStateOf("Checking...") }
    var busy by remember { mutableStateOf(false) }
    var errorMsg by remember { mutableStateOf<String?>(null) }
    var syncMsg by remember { mutableStateOf<String?>(null) }
    var result by remember { mutableStateOf<GradeResult?>(null) }
    var overrides by remember { mutableStateOf<Map<String, Boolean>>(emptyMap()) }
    var onDeviceCount by remember { mutableIntStateOf(0) }
    var cloudCount by remember { mutableIntStateOf(0) }
    var roster by remember { mutableStateOf(SAMPLE_ROSTER) }
    var pendingPhotoUri by remember { mutableStateOf<Uri?>(null) }
    var batch by remember { mutableStateOf<List<BatchItem>>(emptyList()) }
    var selectedBatchIndex by remember { mutableStateOf<Int?>(null) }
    // Which student each graded page belongs to (key = batch index, or -1 for a single page).
    // Filled from the name on the page when it matches the roster; the teacher can always change it.
    var assignedStudent by remember { mutableStateOf<Map<Int, String>>(emptyMap()) }
    var pickerOpen by remember { mutableStateOf(false) }

    fun matchByName(name: String): StudentSummary? {
        val first = name.trim().split(" ").firstOrNull()?.takeIf { it.length >= 2 } ?: return null
        return roster.firstOrNull { it.name.split(" ").first().equals(first, ignoreCase = true) }
    }

    fun studentFor(key: Int, r: GradeResult?): StudentSummary? =
        assignedStudent[key]?.let { id -> roster.firstOrNull { it.id == id } }
            ?: r?.let { matchByName(it.payload.studentName) }

    LaunchedEffect(Unit) {
        runCatching {
            if (Firebase.auth.currentUser == null) {
                Firebase.auth.signInAnonymously().await()
            }
        }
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
            runCatching { grader.gradeBitmap(bmp) }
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

    /**
     * Grades many photos. Nano takes one image per request and the phone has one Nano,
     * so on-device pages run one after another; cloud pages run up to 4 at a time.
     */
    fun gradeMany(uris: List<Uri>) {
        if (uris.isEmpty()) return
        scope.launch {
            busy = true
            errorMsg = null
            syncMsg = null
            overrides = emptyMap()
            result = null
            selectedBatchIndex = null
            assignedStudent = emptyMap()
            batch = uris.indices.map { BatchItem(it, "Queued") }
            val parallel = if (nanoStatus.startsWith("AVAILABLE")) 1 else 4
            val gate = Semaphore(parallel)
            uris.mapIndexed { i, uri ->
                async {
                    gate.withPermit {
                        updateBatch(i) { it.copy(status = "Grading") }
                        runCatching {
                            val bmp = withContext(Dispatchers.IO) { decodeUri(uri) }
                            grader.gradeBitmap(bmp)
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
        if (saved && uri != null) {
            runCatching { decodeUri(uri) }
                .onSuccess { gradeBitmap(it) }
                .onFailure { errorMsg = "Could not read photo: ${it.message}" }
        }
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
    ) { uris: List<Uri> ->
        when {
            uris.size == 1 -> {
                batch = emptyList()
                runCatching { decodeUri(uris[0]) }
                    .onSuccess { gradeBitmap(it) }
                    .onFailure { errorMsg = "Could not open image: ${it.message}" }
            }
            uris.size > 1 -> gradeMany(uris)
        }
    }

    /** Returns false (and shows why) when the page has no student yet. */
    fun saveSubmissionToFirestore(
        r: GradeResult,
        answerOverrides: Map<String, Boolean> = overrides,
        key: Int = selectedBatchIndex ?: -1
    ): Boolean {
        val matched = studentFor(key, r) ?: run {
            errorMsg = "Choose which student this page belongs to, then save."
            return false
        }
        scope.launch {
            val uid = Firebase.auth.currentUser?.uid ?: "guest"
            val finalAnswers = r.payload.answers.map { a ->
                val corr = answerOverrides[a.id] ?: a.correct
                mapOf(
                    "id" to a.id,
                    "studentAnswer" to a.studentAnswer,
                    "correct" to corr,
                    "confidence" to a.confidence
                )
            }
            val finalScore = finalAnswers.count { it["correct"] == true }
            val pct = (finalScore * 100) / maxOf(1, r.maxScore)

            roster = roster.map { if (it.id == matched.id) it.copy(scorePct = pct) else it }

            runCatching {
                Firebase.firestore.collection("teachers").document(uid)
                    .collection("submissions").document("${matched.id}_${System.currentTimeMillis()}")
                    .set(
                        mapOf(
                            "studentId" to matched.id,
                            "studentName" to matched.name,
                            "score" to finalScore,
                            "maxScore" to r.maxScore,
                            "engine" to r.engine,
                            "answers" to finalAnswers,
                            "gradedAt" to System.currentTimeMillis()
                        )
                    )
            }
            syncMsg = "Saved ${matched.name} ($finalScore/${r.maxScore}) to Firestore offline cache"
        }
        return true
    }

    val bgBrush = Brush.verticalGradient(
        colors = listOf(Color(0xFFFFFFFF), Color(0xFFF6F9FC), Color(0xFFEEF4FA))
    )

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
                    Box(
                        modifier = Modifier.size(38.dp).clip(RoundedCornerShape(11.dp)).background(InkDark),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(Icons.Rounded.School, contentDescription = null, tint = Color.White, modifier = Modifier.size(20.dp))
                    }
                    Column {
                        Text("GradeSnap", fontSize = 18.sp, fontWeight = FontWeight.ExtraBold, color = InkDark)
                        Text("Grade 5 Maths · Room 3", fontSize = 12.sp, color = InkMuted)
                    }
                }

                val isNanoReady = nanoStatus.startsWith("AVAILABLE")
                Surface(
                    shape = RoundedCornerShape(999.dp),
                    color = if (isNanoReady) EmeraldSoft else SteelSoft,
                    border = BorderStroke(1.dp, if (isNanoReady) Color(0xFFB8EBD5) else Color(0xFFD5E4F2))
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 11.dp, vertical = 5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp)
                    ) {
                        Icon(
                            if (isNanoReady) Icons.Rounded.Memory else Icons.Rounded.Cloud,
                            contentDescription = null,
                            tint = if (isNanoReady) EmeraldTeal else SteelBlue,
                            modifier = Modifier.size(14.dp)
                        )
                        Text(
                            if (isNanoReady) "Nano Ready" else "Cloud Hybrid",
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                            color = if (isNanoReady) EmeraldTeal else SteelBlue
                        )
                    }
                }
            }

            when (activeTab) {
                AppTab.HOME -> {
                    val classAvg = roster.map { it.scorePct }.average().toInt()
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        MetricTile(Modifier.weight(1f), "On-Device ($0)", "$onDeviceCount", Icons.Rounded.Memory, EmeraldTeal, EmeraldSoft)
                        MetricTile(Modifier.weight(1f), "Class Avg", "$classAvg%", Icons.Rounded.TrendingUp, SteelBlue, SteelSoft)
                    }
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        MetricTile(Modifier.weight(1f), "Students", "${roster.size}", Icons.Rounded.Groups, InkDark, Color(0xFFF2F5F9))
                        MetricTile(Modifier.weight(1f), "Cloud Calls", "$cloudCount", Icons.Rounded.CloudDone, SteelBlue, SteelSoft)
                    }

                    Surface(
                        shape = RoundedCornerShape(18.dp),
                        color = SurfaceWhite,
                        border = BorderStroke(1.dp, Hairline),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text("Class Skill Mastery", fontWeight = FontWeight.Bold, fontSize = 15.sp, color = InkDark)
                            SkillBarRow("M5.MUL · Multiplication", 84, EmeraldTeal)
                            SkillBarRow("M5.DIV · Division", 77, SteelBlue)
                            SkillBarRow("M5.FRC · Fractions", 55, WarnText)
                            SkillBarRow("M5.DEC · Decimals", 65, InkDark)
                        }
                    }

                    Button(
                        onClick = { activeTab = AppTab.SNAP },
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = InkDark),
                        modifier = Modifier.fillMaxWidth().height(48.dp)
                    ) {
                        Icon(Icons.Rounded.CameraAlt, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(8.dp))
                        Text("Start Grading Worksheets", fontWeight = FontWeight.Bold)
                    }
                }

                AppTab.SNAP -> {
                    // Compact Action Bar
                    Surface(
                        shape = RoundedCornerShape(18.dp),
                        color = InkDark,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Row(
                            modifier = Modifier.padding(16.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text("Grade Worksheet", color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                                Text("Full-res camera or pick from GradeSnapSamples", color = Color(0xFFCBD5E1), fontSize = 12.sp)
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                FilledIconButton(
                                    onClick = { galleryLauncher.launch("image/*") },
                                    enabled = !busy,
                                    colors = IconButtonDefaults.filledIconButtonColors(containerColor = Color(0xFF1F2937))
                                ) {
                                    Icon(Icons.Rounded.PhotoLibrary, contentDescription = "Pick Photo", tint = Color.White)
                                }
                                FilledIconButton(
                                    onClick = { launchCameraWithPermission() },
                                    enabled = !busy,
                                    colors = IconButtonDefaults.filledIconButtonColors(containerColor = EmeraldTeal)
                                ) {
                                    if (busy) {
                                        CircularProgressIndicator(modifier = Modifier.size(20.dp), color = Color.White, strokeWidth = 2.5.dp)
                                    } else {
                                        Icon(Icons.Rounded.CameraAlt, contentDescription = "Snap", tint = Color.White)
                                    }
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

                    if (batch.size > 1) {
                        val done = batch.count { it.status == "Done" }
                        val local = batch.count { it.result?.engine == "on-device" }
                        Surface(
                            shape = RoundedCornerShape(18.dp),
                            color = SurfaceWhite,
                            border = BorderStroke(1.dp, Hairline),
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Column(Modifier.weight(1f)) {
                                        Text("Batch: $done of ${batch.size} graded", fontWeight = FontWeight.Bold, fontSize = 14.5.sp, color = InkDark)
                                        Text(
                                            "$local on-device · ${done - local} cloud · " +
                                                if (nanoStatus.startsWith("AVAILABLE")) "one at a time on Nano" else "4 at a time in cloud",
                                            fontSize = 12.sp, color = InkMuted
                                        )
                                    }
                                    if (!busy && done > 0 && batch.any { it.result != null && !it.saved }) {
                                        Button(
                                            onClick = {
                                                var savedNow = 0
                                                var missing = 0
                                                batch.filter { it.result != null && !it.saved }.forEach { item ->
                                                    if (studentFor(item.index, item.result) == null) { missing++; return@forEach }
                                                    val ov = if (item.index == selectedBatchIndex) overrides else emptyMap()
                                                    if (saveSubmissionToFirestore(item.result!!, ov, item.index)) {
                                                        updateBatch(item.index) { it.copy(saved = true) }
                                                        savedNow++
                                                    }
                                                }
                                                syncMsg = "Saved $savedNow worksheets (they sync when online)"
                                                errorMsg = if (missing > 0) "$missing page(s) need a student: tap them in the list and choose." else null
                                            },
                                            shape = RoundedCornerShape(10.dp),
                                            colors = ButtonDefaults.buttonColors(containerColor = EmeraldTeal)
                                        ) {
                                            Icon(Icons.Rounded.Save, contentDescription = null, modifier = Modifier.size(16.dp))
                                            Spacer(Modifier.width(6.dp))
                                            Text("Save all")
                                        }
                                    }
                                }
                                Column(
                                    Modifier.heightIn(max = 190.dp).verticalScroll(androidx.compose.foundation.rememberScrollState()),
                                    verticalArrangement = Arrangement.spacedBy(6.dp)
                                ) {
                                    batch.forEach { item ->
                                        val r = item.result
                                        val selected = item.index == selectedBatchIndex
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clip(RoundedCornerShape(10.dp))
                                                .background(if (selected) SteelSoft else Color(0xFFF7F9FC))
                                                .clickable(enabled = r != null) {
                                                    if (r != null && item.index != selectedBatchIndex) {
                                                        result = r
                                                        overrides = emptyMap()
                                                        selectedBatchIndex = item.index
                                                    }
                                                }
                                                .padding(horizontal = 12.dp, vertical = 9.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                                        ) {
                                            when (item.status) {
                                                "Done" -> Icon(
                                                    if (r?.engine == "on-device") Icons.Rounded.Memory else Icons.Rounded.Cloud,
                                                    contentDescription = r?.engine, tint = if (r?.engine == "on-device") EmeraldTeal else SteelBlue,
                                                    modifier = Modifier.size(16.dp)
                                                )
                                                "Grading" -> CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp, color = SteelBlue)
                                                "Failed" -> Icon(Icons.Rounded.ErrorOutline, contentDescription = "Failed", tint = Color(0xFFB42318), modifier = Modifier.size(16.dp))
                                                else -> Icon(Icons.Rounded.Schedule, contentDescription = "Queued", tint = InkMuted, modifier = Modifier.size(16.dp))
                                            }
                                            Text(
                                                studentFor(item.index, r)?.name
                                                    ?: if (r != null) "Page ${item.index + 1} · choose student" else "Page ${item.index + 1}",
                                                fontSize = 13.sp, color = InkDark, fontWeight = FontWeight.SemiBold,
                                                modifier = Modifier.weight(1f)
                                            )
                                            Text(
                                                when {
                                                    r != null -> "${r.score}/${r.maxScore}" + if (item.saved) " · saved" else ""
                                                    item.status == "Failed" -> "failed"
                                                    else -> item.status.lowercase()
                                                },
                                                fontSize = 12.5.sp, color = InkMuted
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }

                    if (result == null && !busy && batch.isEmpty()) {
                        Surface(
                            shape = RoundedCornerShape(18.dp),
                            color = SurfaceWhite,
                            border = BorderStroke(1.dp, Hairline),
                            modifier = Modifier.fillMaxWidth().weight(1f)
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
                                    "Tap the gallery icon and select one or many worksheets (try all 10 in GradeSnapSamples), or tap the camera to snap paper.",
                                    fontSize = 13.sp,
                                    color = InkMuted
                                )
                            }
                        }
                    }

                    result?.let { r ->
                        val isLocal = r.engine == "on-device"
                        val computedScore = r.payload.answers.count { a -> overrides[a.id] ?: a.correct }
                        Surface(
                            shape = RoundedCornerShape(18.dp),
                            color = SurfaceWhite,
                            border = BorderStroke(1.dp, Hairline),
                            modifier = Modifier.weight(1f).fillMaxWidth()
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
                                    Text("$computedScore/${r.maxScore}", fontSize = 19.sp, fontWeight = FontWeight.ExtraBold, color = InkDark)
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
                                        shape = RoundedCornerShape(10.dp),
                                        colors = ButtonDefaults.buttonColors(containerColor = EmeraldTeal),
                                        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp)
                                    ) {
                                        Icon(Icons.Rounded.Save, contentDescription = null, modifier = Modifier.size(15.dp))
                                        Spacer(Modifier.width(5.dp))
                                        Text("Save", fontSize = 12.5.sp, fontWeight = FontWeight.Bold)
                                    }
                                }

                                LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.weight(1f)) {
                                    items(r.payload.answers) { a ->
                                        val isCorrect = overrides[a.id] ?: a.correct
                                        val lowConf = a.confidence != "high"
                                        Surface(
                                            shape = RoundedCornerShape(12.dp),
                                            color = if (lowConf) WarnBg else Color(0xFFF8FAFC),
                                            border = BorderStroke(1.dp, if (lowConf) Color(0xFFF5DCB0) else Hairline),
                                            modifier = Modifier.fillMaxWidth().clickable {
                                                overrides = overrides + (a.id to !isCorrect)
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
                                                    Text(a.confidence, fontSize = 12.sp, color = InkMuted)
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
                }

                AppTab.STUDENTS -> {
                    Text("Class Roster (${roster.size} Students)", fontWeight = FontWeight.Bold, fontSize = 16.sp, color = InkDark)
                    LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.weight(1f)) {
                        items(roster) { s ->
                            Surface(
                                shape = RoundedCornerShape(14.dp),
                                color = SurfaceWhite,
                                border = BorderStroke(1.dp, Hairline),
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Row(
                                    Modifier.padding(12.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                        Box(
                                            modifier = Modifier.size(36.dp).clip(RoundedCornerShape(10.dp)).background(SteelSoft),
                                            contentAlignment = Alignment.Center
                                        ) {
                                            Text(
                                                s.name.split(" ").mapNotNull { it.firstOrNull() }.joinToString(""),
                                                fontWeight = FontWeight.Bold,
                                                color = SteelBlue,
                                                fontSize = 13.sp
                                            )
                                        }
                                        Column {
                                            Text(s.name, fontWeight = FontWeight.Bold, fontSize = 14.sp, color = InkDark)
                                            Text("Parent language: ${s.parentLang}", fontSize = 12.sp, color = InkMuted)
                                        }
                                    }
                                    Surface(
                                        shape = RoundedCornerShape(999.dp),
                                        color = if (s.scorePct >= 75) EmeraldSoft else WarnBg
                                    ) {
                                        Text(
                                            "${s.scorePct}%",
                                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                                            fontWeight = FontWeight.Bold,
                                            fontSize = 12.5.sp,
                                            color = if (s.scorePct >= 75) EmeraldTeal else WarnText
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                AppTab.ENGINE -> {
                    Surface(
                        shape = RoundedCornerShape(18.dp),
                        color = SurfaceWhite,
                        border = BorderStroke(1.dp, Hairline),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text("Hybrid AI Diagnostics", fontWeight = FontWeight.Bold, fontSize = 16.sp, color = InkDark)
                            Text("On-Device Gemini Nano 4: $nanoStatus", fontSize = 13.5.sp, color = InkMuted)
                            Text("Remote Config Cloud Model: $cloudModel", fontSize = 13.5.sp, color = InkMuted)
                            Text("Inference Mode: PREFER_ON_DEVICE (auto cloud fallback)", fontSize = 13.5.sp, color = InkMuted)
                            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                Button(
                                    onClick = {
                                        scope.launch {
                                            nanoStatus = runCatching { grader.checkOnDeviceStatus() }.getOrElse { "Err: ${it.message}" }
                                        }
                                    },
                                    shape = RoundedCornerShape(10.dp),
                                    colors = ButtonDefaults.buttonColors(containerColor = InkDark)
                                ) { Text("Re-check Nano") }
                                if (nanoStatus == "DOWNLOADABLE") {
                                    Button(
                                        onClick = {
                                            nanoStatus = "Requesting download..."
                                            // Poll the real status too: AICore may download without emitting progress events.
                                            val poller = scope.launch {
                                                while (true) {
                                                    kotlinx.coroutines.delay(5000)
                                                    val st = runCatching { grader.checkOnDeviceStatus() }.getOrElse { "Err: ${it.message}" }
                                                    android.util.Log.i("GradeSnapSpike", "poll status=$st")
                                                    if (st.startsWith("AVAILABLE")) { nanoStatus = st; break }
                                                    if (!nanoStatus.startsWith("Downloading")) nanoStatus = "$st (waiting...)"
                                                }
                                            }
                                            scope.launch {
                                                runCatching {
                                                    grader.downloadOnDeviceModel().collect {
                                                        android.util.Log.i("GradeSnapSpike", "download: $it")
                                                        nanoStatus = it
                                                    }
                                                }.onFailure {
                                                    android.util.Log.e("GradeSnapSpike", "download failed", it)
                                                    nanoStatus = "Download error: ${it.message}"
                                                    poller.cancel()
                                                }
                                            }
                                        },
                                        shape = RoundedCornerShape(10.dp),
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
                .shadow(10.dp, RoundedCornerShape(999.dp))
                .clip(RoundedCornerShape(999.dp))
                .background(Color(0xF2FFFFFF))
                .border(1.dp, Hairline, RoundedCornerShape(999.dp))
                .padding(horizontal = 8.dp, vertical = 6.dp)
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                NavIconBtn(Icons.Rounded.Home, activeTab == AppTab.HOME) { activeTab = AppTab.HOME }
                NavIconBtn(Icons.Rounded.CameraAlt, activeTab == AppTab.SNAP) { activeTab = AppTab.SNAP }
                NavIconBtn(Icons.Rounded.Groups, activeTab == AppTab.STUDENTS) { activeTab = AppTab.STUDENTS }
                NavIconBtn(Icons.Rounded.Memory, activeTab == AppTab.ENGINE) { activeTab = AppTab.ENGINE }
            }
        }
    }
}

@Composable
private fun MetricTile(
    modifier: Modifier,
    title: String,
    value: String,
    icon: ImageVector,
    tint: Color,
    iconBg: Color
) {
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(16.dp),
        color = SurfaceWhite,
        border = BorderStroke(1.dp, Hairline)
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Box(
                modifier = Modifier.size(34.dp).clip(RoundedCornerShape(10.dp)).background(iconBg),
                contentAlignment = Alignment.Center
            ) {
                Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(18.dp))
            }
            Text(value, fontSize = 22.sp, fontWeight = FontWeight.ExtraBold, color = InkDark)
            Text(title, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = InkMuted)
        }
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
            .background(if (selected) InkDark else Color.Transparent)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center
    ) {
        Icon(
            icon,
            contentDescription = null,
            tint = if (selected) Color.White else InkMuted,
            modifier = Modifier.size(21.dp)
        )
    }
}
