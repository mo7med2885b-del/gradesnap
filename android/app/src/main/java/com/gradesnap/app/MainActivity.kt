package com.gradesnap.app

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
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.google.firebase.Firebase
import com.google.firebase.remoteconfig.remoteConfig
import com.google.firebase.remoteconfig.remoteConfigSettings
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme {
                SpikeScreen()
            }
        }
    }
}

@Composable
fun SpikeScreen() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var cloudModel by remember { mutableStateOf("gemini-3.8-flash") }
    val grader = remember(cloudModel) { HybridGrader(cloudModelName = cloudModel) }

    var nanoStatus by remember { mutableStateOf("Checking...") }
    var busy by remember { mutableStateOf(false) }
    var errorMsg by remember { mutableStateOf<String?>(null) }
    var result by remember { mutableStateOf<GradeResult?>(null) }

    LaunchedEffect(Unit) {
        runCatching {
            val rc = Firebase.remoteConfig
            rc.setConfigSettingsAsync(remoteConfigSettings { minimumFetchIntervalInSeconds = 10 }).await()
            rc.setDefaultsAsync(mapOf("cloud_model" to "gemini-3.8-flash")).await()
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
                .onSuccess { result = it }
                .onFailure { errorMsg = it.message ?: it.toString() }
            busy = false
        }
    }

    val cameraLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.TakePicturePreview()
    ) { bmp -> if (bmp != null) gradeBitmap(bmp) }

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

    Scaffold(
        topBar = {
            @OptIn(ExperimentalMaterial3Api::class)
            TopAppBar(title = { Text("GradeSnap · S25 Ultra Spike", fontWeight = FontWeight.Bold) })
        }
    ) { pad ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(pad)
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Card(modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("Gemini Nano 4 Status: $nanoStatus", fontWeight = FontWeight.SemiBold)
                    if (nanoStatus == "DOWNLOADABLE") {
                        Button(onClick = {
                            scope.launch {
                                grader.downloadOnDeviceModel().collect { nanoStatus = it }
                            }
                        }) { Text("Download On-Device Model") }
                    }
                }
            }

            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Button(
                    onClick = { cameraLauncher.launch(null) },
                    enabled = !busy,
                    modifier = Modifier.weight(1f)
                ) { Text("Snap Worksheet") }
                OutlinedButton(
                    onClick = { galleryLauncher.launch("image/*") },
                    enabled = !busy,
                    modifier = Modifier.weight(1f)
                ) { Text("Pick Photo") }
            }

            if (busy) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    CircularProgressIndicator(modifier = Modifier.size(20.dp))
                    Text("Grading with PREFER_ON_DEVICE...")
                }
            }

            errorMsg?.let {
                Text("Error: $it", color = MaterialTheme.colorScheme.error)
            }

            result?.let { r ->
                val isLocal = r.engine == "on-device"
                val badgeBg = if (isLocal) Color(0xFFD1FAE5) else Color(0xFFDBEAFE)
                val badgeText = if (isLocal) "⚡ On-device · Gemini Nano · \$0 · 0 MB" else "☁️ Cloud · Gemini Fallback"

                Box(
                    modifier = Modifier
                        .background(badgeBg, RoundedCornerShape(999.dp))
                        .padding(horizontal = 12.dp, vertical = 6.dp)
                ) {
                    Text("$badgeText (${r.latencyMs} ms)", fontWeight = FontWeight.SemiBold)
                }

                Text(
                    "Student: ${r.payload.studentName.ifBlank { "(unreadable)" }}  ·  Score: ${r.score}/${r.maxScore}",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold
                )

                LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.weight(1f)) {
                    items(r.payload.answers) { a ->
                        val lowConf = a.confidence != "high"
                        Card(
                            colors = CardDefaults.cardColors(
                                containerColor = if (lowConf) Color(0xFFFEF3C7) else MaterialTheme.colorScheme.surfaceVariant
                            )
                        ) {
                            Row(
                                Modifier.fillMaxWidth().padding(10.dp),
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text("Q${a.id}: ${a.studentAnswer.ifBlank { "—" }}", fontWeight = FontWeight.Medium)
                                Text("${if (a.correct) "✅" else "❌"} · ${a.confidence}")
                            }
                        }
                    }
                }
            }
        }
    }
}
