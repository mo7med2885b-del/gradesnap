package com.gradesnap.app

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import androidx.core.content.ContextCompat
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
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
import com.google.firebase.Firebase
import com.google.firebase.remoteconfig.remoteConfig
import com.google.firebase.remoteconfig.remoteConfigSettings
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await

private val RoyalBlue = Color(0xFF1F5685)
private val EmeraldTeal = Color(0xFF0D7A5F)
private val GlassWhite = Color(0xEBFFFFFF)
private val GlassBorder = Color(0xFFE4EAF2)
private val InkDark = Color(0xFF111827)
private val InkMuted = Color(0xFF5B6778)
private val LocalGreenBg = Color(0xFFECFDF5)
private val LocalGreenText = Color(0xFF0D7A5F)
private val WarnBg = Color(0xFFFFF8EB)
private val WarnText = Color(0xFF8A4B08)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme {
                GradeSnapGlassApp()
            }
        }
    }
}

private enum class AppTab { HOME, SNAP, STUDENTS, STATUS }

@Composable
fun GradeSnapGlassApp() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()

    var activeTab by remember { mutableStateOf(AppTab.SNAP) }
    var cloudModel by remember { mutableStateOf("gemini-3.5-flash-lite") }
    val grader = remember(cloudModel) { HybridGrader(cloudModelName = cloudModel) }

    var nanoStatus by remember { mutableStateOf("Checking...") }
    var busy by remember { mutableStateOf(false) }
    var errorMsg by remember { mutableStateOf<String?>(null) }
    var result by remember { mutableStateOf<GradeResult?>(null) }
    var onDeviceCount by remember { mutableIntStateOf(0) }
    var cloudCount by remember { mutableIntStateOf(0) }

    LaunchedEffect(Unit) {
        runCatching {
            val rc = Firebase.remoteConfig
            rc.setConfigSettingsAsync(remoteConfigSettings { minimumFetchIntervalInSeconds = 10 }).await()
            rc.setDefaultsAsync(mapOf("cloud_model" to "gemini-3.5-flash-lite")).await()
            rc.fetchAndActivate().await()
            val fetched = rc.getString("cloud_model")
            if (fetched.isNotBlank()) cloudModel = fetched
        }
        nanoStatus = runCatching { grader.checkOnDeviceStatus() }
            .getOrElse { "Error: ${it.message}" }
    }

    fun gradeBitmap(bmp: Bitmap) {
        scope.launch {
            busy = true
            errorMsg = null
            runCatching { grader.gradeBitmap(bmp) }
                .onSuccess {
                    result = it
                    if (it.engine == "on-device") onDeviceCount++ else cloudCount++
                    activeTab = AppTab.SNAP
                }
                .onFailure { errorMsg = it.message ?: it.toString() }
            busy = false
        }
    }

    val cameraLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.TakePicturePreview()
    ) { bmp -> if (bmp != null) gradeBitmap(bmp) }

    val cameraPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) cameraLauncher.launch(null)
        else errorMsg = "Camera permission is required to snap worksheets."
    }

    fun launchCameraWithPermission() {
        val granted = ContextCompat.checkSelfPermission(ctx, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        if (granted) cameraLauncher.launch(null)
        else cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
    }

    val galleryLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.GetContent()
    ) { uri: Uri? ->
        if (uri != null) {
            val bmp = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                ImageDecoder.decodeBitmap(ImageDecoder.createSource(ctx.contentResolver, uri))
                    .copy(Bitmap.Config.ARGB_8888, false)
            } else {
                @Suppress("DEPRECATION")
                MediaStore.Images.Media.getBitmap(ctx.contentResolver, uri)
            }
            gradeBitmap(bmp)
        }
    }

    val bgBrush = Brush.verticalGradient(
        colors = listOf(Color(0xFFE4ECFF), Color(0xFFF6F8FF), Color(0xFFEEF2FF))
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
            // Top bar
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Box(
                        modifier = Modifier
                            .size(40.dp)
                            .clip(CircleShape)
                            .background(RoyalBlue),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(Icons.Rounded.School, contentDescription = null, tint = Color.White, modifier = Modifier.size(22.dp))
                    }
                    Column {
                        Text("GradeSnap", fontSize = 20.sp, fontWeight = FontWeight.ExtraBold, color = InkDark)
                        Text("Grade 5 Maths · Room 3", fontSize = 12.sp, color = InkMuted)
                    }
                }

                Surface(
                    shape = RoundedCornerShape(999.dp),
                    color = if (nanoStatus.startsWith("AVAILABLE")) LocalGreenBg else GlassWhite,
                    border = BorderStroke(1.dp, GlassBorder)
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp)
                    ) {
                        Icon(
                            if (nanoStatus.startsWith("AVAILABLE")) Icons.Rounded.Memory else Icons.Rounded.Cloud,
                            contentDescription = null,
                            tint = if (nanoStatus.startsWith("AVAILABLE")) LocalGreenText else RoyalBlue,
                            modifier = Modifier.size(15.dp)
                        )
                        Text(
                            if (nanoStatus.startsWith("AVAILABLE")) "Nano Ready" else nanoStatus.take(14),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                            color = if (nanoStatus.startsWith("AVAILABLE")) LocalGreenText else RoyalBlue
                        )
                    }
                }
            }

            // Hero glass stat tiles
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                GlassMetricCard(
                    modifier = Modifier.weight(1f),
                    title = "On-Device ($0)",
                    value = "$onDeviceCount",
                    subtitle = "Gemini Nano 4",
                    icon = Icons.Rounded.Memory,
                    accent = RoyalBlue,
                    bg = Color(0xCCBACBFF)
                )
                GlassMetricCard(
                    modifier = Modifier.weight(1f),
                    title = "Cloud Fallback",
                    value = "$cloudCount",
                    subtitle = cloudModel,
                    icon = Icons.Rounded.CloudDone,
                    accent = Color(0xFF4F46E5),
                    bg = GlassWhite
                )
            }

            if (nanoStatus == "DOWNLOADABLE") {
                Button(
                    onClick = {
                        scope.launch {
                            grader.downloadOnDeviceModel().collect { nanoStatus = it }
                        }
                    },
                    shape = RoundedCornerShape(999.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = RoyalBlue),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Icon(Icons.Rounded.Download, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text("Download On-Device Gemini Nano 4", fontWeight = FontWeight.Bold)
                }
            }

            // Primary Hero Capture Card (inspired by royal-blue assistant card)
            Surface(
                shape = RoundedCornerShape(26.dp),
                color = RoyalBlue,
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(
                    modifier = Modifier.padding(20.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    Text(
                        "Snap a Student Worksheet",
                        color = Color.White,
                        fontSize = 18.sp,
                        fontWeight = FontWeight.Bold
                    )
                    Text(
                        "Grades offline on your S25 Ultra via Gemini Nano 4. Photos stay private on this phone.",
                        color = Color(0xFFDCE5FF),
                        fontSize = 13.sp
                    )
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        FilledIconButton(
                            onClick = { galleryLauncher.launch("image/*") },
                            enabled = !busy,
                            colors = IconButtonDefaults.filledIconButtonColors(containerColor = Color(0x33FFFFFF)),
                            modifier = Modifier.size(50.dp)
                        ) {
                            Icon(Icons.Rounded.PhotoLibrary, contentDescription = "Pick Photo", tint = Color.White)
                        }
                        FilledIconButton(
                            onClick = { launchCameraWithPermission() },
                            enabled = !busy,
                            colors = IconButtonDefaults.filledIconButtonColors(containerColor = Color.White),
                            modifier = Modifier.size(66.dp)
                        ) {
                            if (busy) {
                                CircularProgressIndicator(modifier = Modifier.size(26.dp), color = RoyalBlue, strokeWidth = 3.dp)
                            } else {
                                Icon(Icons.Rounded.CameraAlt, contentDescription = "Snap Worksheet", tint = RoyalBlue, modifier = Modifier.size(30.dp))
                            }
                        }
                        FilledIconButton(
                            onClick = {
                                scope.launch {
                                    nanoStatus = runCatching { grader.checkOnDeviceStatus() }.getOrElse { "Err" }
                                }
                            },
                            enabled = !busy,
                            colors = IconButtonDefaults.filledIconButtonColors(containerColor = Color(0x33FFFFFF)),
                            modifier = Modifier.size(50.dp)
                        ) {
                            Icon(Icons.Rounded.Refresh, contentDescription = "Check Nano", tint = Color.White)
                        }
                    }
                }
            }

            errorMsg?.let {
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = Color(0xFFFEE2E2),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(Modifier.padding(12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Rounded.ErrorOutline, contentDescription = null, tint = Color(0xFFB91C1C))
                        Text(it, color = Color(0xFFB91C1C), fontSize = 13.sp)
                    }
                }
            }

            result?.let { r ->
                val isLocal = r.engine == "on-device"
                Surface(
                    shape = RoundedCornerShape(22.dp),
                    color = GlassWhite,
                    border = BorderStroke(1.dp, GlassBorder),
                    modifier = Modifier.weight(1f).fillMaxWidth()
                ) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Surface(
                                shape = RoundedCornerShape(999.dp),
                                color = if (isLocal) LocalGreenBg else Color(0xFFE0E7FF)
                            ) {
                                Row(
                                    Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(5.dp)
                                ) {
                                    Icon(
                                        if (isLocal) Icons.Rounded.Memory else Icons.Rounded.Cloud,
                                        contentDescription = null,
                                        tint = if (isLocal) LocalGreenText else RoyalBlue,
                                        modifier = Modifier.size(14.dp)
                                    )
                                    Text(
                                        if (isLocal) "On-device · Nano · \$0 (${r.latencyMs}ms)" else "Cloud · $cloudModel (${r.latencyMs}ms)",
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.Bold,
                                        color = if (isLocal) LocalGreenText else RoyalBlue
                                    )
                                }
                            }
                            Text(
                                "${r.score}/${r.maxScore}",
                                fontSize = 18.sp,
                                fontWeight = FontWeight.ExtraBold,
                                color = InkDark
                            )
                        }

                        Text(
                            r.payload.studentName.ifBlank { "Student name unreadable" },
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Bold,
                            color = InkDark
                        )

                        LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            items(r.payload.answers) { a ->
                                val lowConf = a.confidence != "high"
                                Surface(
                                    shape = RoundedCornerShape(14.dp),
                                    color = if (lowConf) WarnBg else Color(0xFFF8FAFC)
                                ) {
                                    Row(
                                        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 9.dp),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Text(
                                            "Q${a.id} · ${a.studentAnswer.ifBlank { "Blank" }}",
                                            fontWeight = FontWeight.SemiBold,
                                            color = InkDark
                                        )
                                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                            if (lowConf) {
                                                Icon(Icons.Rounded.WarningAmber, contentDescription = null, tint = WarnText, modifier = Modifier.size(16.dp))
                                            }
                                            Text(a.confidence, fontSize = 12.sp, color = InkMuted)
                                            Icon(
                                                if (a.correct) Icons.Rounded.CheckCircle else Icons.Rounded.Cancel,
                                                contentDescription = null,
                                                tint = if (a.correct) Color(0xFF059669) else Color(0xFFDC2626),
                                                modifier = Modifier.size(18.dp)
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

        // Floating Frosted-Glass Bottom Navigation Pill
        Box(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(bottom = 16.dp)
                .shadow(14.dp, RoundedCornerShape(999.dp))
                .clip(RoundedCornerShape(999.dp))
                .background(Color(0xE6DCE5FF))
                .border(1.dp, Color.White, RoundedCornerShape(999.dp))
                .padding(horizontal = 10.dp, vertical = 8.dp)
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                GlassNavButton(Icons.Rounded.Home, activeTab == AppTab.HOME) { activeTab = AppTab.HOME }
                GlassNavButton(Icons.Rounded.CameraAlt, activeTab == AppTab.SNAP) { activeTab = AppTab.SNAP }
                GlassNavButton(Icons.Rounded.Groups, activeTab == AppTab.STUDENTS) { activeTab = AppTab.STUDENTS }
                GlassNavButton(Icons.Rounded.Memory, activeTab == AppTab.STATUS) { activeTab = AppTab.STATUS }
            }
        }
    }
}

@Composable
private fun GlassMetricCard(
    modifier: Modifier,
    title: String,
    value: String,
    subtitle: String,
    icon: ImageVector,
    accent: Color,
    bg: Color
) {
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(22.dp),
        color = bg,
        border = BorderStroke(1.dp, GlassBorder)
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Box(
                modifier = Modifier.size(34.dp).clip(CircleShape).background(accent),
                contentAlignment = Alignment.Center
            ) {
                Icon(icon, contentDescription = null, tint = Color.White, modifier = Modifier.size(18.dp))
            }
            Text(value, fontSize = 24.sp, fontWeight = FontWeight.ExtraBold, color = InkDark)
            Text(title, fontSize = 12.sp, fontWeight = FontWeight.Bold, color = InkDark)
            Text(subtitle, fontSize = 11.sp, color = InkMuted, maxLines = 1)
        }
    }
}

@Composable
private fun GlassNavButton(icon: ImageVector, selected: Boolean, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .size(46.dp)
            .clip(CircleShape)
            .background(if (selected) InkDark else Color(0x88FFFFFF))
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center
    ) {
        Icon(
            icon,
            contentDescription = null,
            tint = if (selected) Color.White else InkMuted,
            modifier = Modifier.size(22.dp)
        )
    }
}
