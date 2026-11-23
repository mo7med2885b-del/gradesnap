package com.gradesnap.app

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.media.MediaPlayer
import android.util.Base64
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.clickable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.google.firebase.Firebase
import com.google.firebase.ai.InferenceMode
import com.google.firebase.ai.OnDeviceConfig
import com.google.firebase.ai.ai
import com.google.firebase.ai.type.GenerativeBackend
import com.google.firebase.ai.type.InlineDataPart
import com.google.firebase.ai.type.PublicPreviewAPI
import com.google.firebase.ai.type.ResponseModality
import com.google.firebase.ai.type.generationConfig
import com.google.firebase.auth.auth
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.firestore
import com.google.firebase.remoteconfig.remoteConfig
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder

// Same tokens as the web app.
private val RInk = Color(0xFF0F1115)
private val RFrame = Color(0xFF1C1C1E)
private val RMuted = Color(0xFF6B7280)
private val RField = Color(0xFFF5F7FB)
private val RMint = Color(0xFFDFF1E3)
private val RCream = Color(0xFFF8F0D4)
private val RSky = Color(0xFFDCEBFB)
private val RLilac = Color(0xFFE7E0F7)
private val RWarn = Color(0xFFFFF5E1)
private val RPill = RoundedCornerShape(999.dp)
private val RCard = RoundedCornerShape(24.dp)

private val SKILL_DESC = mapOf(
    "M5.MUL" to "Multiplication", "M5.DIV" to "Division", "M5.FRC" to "Fractions", "M5.DEC" to "Decimals"
)

/** Calls the cloud model. Free tier allows only a few requests a minute, so rate limits are waited out. */
internal suspend fun <T> withCloudRetry(tries: Int = 4, block: suspend () -> T): T {
    var last: Throwable? = null
    repeat(tries) { i ->
        try {
            return withTimeout(40_000) { block() }
        } catch (e: Throwable) {
            if (e is CancellationException && e !is TimeoutCancellationException) throw e
            last = e
            val m = e.message.orEmpty()
            val rate = Regex("429|quota|rate limit", RegexOption.IGNORE_CASE).containsMatchIn(m)
            val transient = rate || e is TimeoutCancellationException ||
                Regex("\\b(500|502|503|504)\\b|high demand|overloaded|unavailable", RegexOption.IGNORE_CASE).containsMatchIn(m)
            if (!transient || i == tries - 1) throw e
            delay(if (rate) 9_000L else 1_500L * (i + 1))
        }
    }
    throw last ?: IllegalStateException("cloud call failed")
}

internal fun friendly(e: Throwable): String {
    val m = e.message.orEmpty()
    return when {
        Regex("429|quota|rate limit", RegexOption.IGNORE_CASE).containsMatchIn(m) -> "Too many requests. Try again in a minute."
        e is TimeoutCancellationException || Regex("high demand|overloaded|\\b50\\d\\b", RegexOption.IGNORE_CASE).containsMatchIn(m) -> "The AI is busy. Try again."
        else -> m.take(120).ifBlank { "Something went wrong." }
    }
}

@OptIn(PublicPreviewAPI::class)
internal fun textModel(name: String) = Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(
    modelName = name,
    generationConfig = generationConfig { temperature = 0.3f; responseMimeType = "application/json" },
    onDeviceConfig = OnDeviceConfig(mode = InferenceMode.ONLY_IN_CLOUD)
)

@OptIn(PublicPreviewAPI::class)
private fun voiceModel(name: String) = Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(
    modelName = name,
    generationConfig = generationConfig { responseModalities = listOf(ResponseModality.AUDIO) },
    onDeviceConfig = OnDeviceConfig(mode = InferenceMode.ONLY_IN_CLOUD)
)

/** One request: the report is written directly in the parent's language. */
private suspend fun writeReport(model: String, s: StudentSummary, lang: String): String {
    val p = perfOf(s)
    val skills = s.mistakes.map { it.skill }.toSet().associateWith { SKILL_DESC[it] ?: it }
    val prompt = listOf(
        "You write a warm, clear, parent-friendly progress report for one student.",
        "Use ONLY the provided student data and curriculum skills. Keep under 120 words.",
        "Write EVERY text field in natural, warm, everyday $lang. Keep numbers, fractions and skill codes (like M5.FRC) exactly as given.",
        "Student: ${s.first}, latest worksheet score: ${p.latest ?: 0}%",
        if (skills.isNotEmpty()) "Skills (code: description): ${JSONObject(skills)}" else "",
        "Mistakes on the latest worksheet (question, skill, expected, student wrote): " +
            JSONArray(s.mistakes.map { JSONObject(mapOf("id" to it.id, "skillCode" to it.skill, "expected" to it.expected, "got" to it.got)) }),
        if (s.mistakes.isEmpty()) "There were no mistakes: celebrate and suggest one stretch activity." else "",
        "Never invent scores, skills, or mistakes that are not listed above.",
        "Reply with JSON only: {\"summary\": \"...\", \"strengths\": [\"...\"], \"toPractice\": [{\"skill\": \"...\", \"tip\": \"...\"}], \"progressNote\": \"...\"}"
    ).filter { it.isNotBlank() }.joinToString("\n")
    val res = withCloudRetry { textModel(model).generateContent(prompt) }
    val o = JSONObject(res.text.orEmpty().let { it.substring(it.indexOf('{'), it.lastIndexOf('}') + 1) })
    val strengths = o.optJSONArray("strengths")?.let { a -> (0 until a.length()).map { a.getString(it) } }.orEmpty()
    val practice = o.optJSONArray("toPractice")?.let { a -> (0 until a.length()).map { a.getJSONObject(it) } }.orEmpty()
    return listOf(
        o.optString("summary"),
        if (strengths.isNotEmpty()) strengths.joinToString("; ") + "." else "",
        practice.joinToString(" ") { "${it.optString("skill")}: ${it.optString("tip")}" },
        o.optString("progressNote")
    ).filter { it.isNotBlank() }.joinToString(" ")
}

private fun pcmToWav(pcm: ByteArray, rate: Int = 24000): ByteArray {
    val b = ByteBuffer.allocate(44 + pcm.size).order(ByteOrder.LITTLE_ENDIAN)
    b.put("RIFF".toByteArray()).putInt(36 + pcm.size).put("WAVE".toByteArray()).put("fmt ".toByteArray())
    b.putInt(16).putShort(1).putShort(1).putInt(rate).putInt(rate * 2).putShort(2).putShort(16)
    b.put("data".toByteArray()).putInt(pcm.size).put(pcm)
    return b.array()
}

/** Only the report text is sent: any instruction would be spoken aloud. */
private suspend fun speak(model: String, text: String): ByteArray {
    val res = withCloudRetry { voiceModel(model).generateContent(text.trim()) }
    val part = res.candidates.firstOrNull()?.content?.parts?.filterIsInstance<InlineDataPart>()?.firstOrNull()
        ?: error("No audio returned")
    val mime = part.mimeType.lowercase()
    return if ("l16" in mime || "pcm" in mime) pcmToWav(part.inlineData) else part.inlineData
}

/** Same Firestore layout as the web: sharedReports/{token} + audio chunks, so the same link works for parents. */
private suspend fun saveShared(uid: String, token: String, first: String, text: String, lang: String, wav: ByteArray) {
    val db = Firebase.firestore
    val b64 = Base64.encodeToString(wav, Base64.NO_WRAP)
    val chunks = b64.chunked(700_000)
    val batch = db.batch()
    batch.set(
        db.collection("sharedReports").document(token),
        mapOf(
            "ownerUid" to uid, "firstName" to first, "translatedText" to text, "language" to lang,
            "audioMime" to "audio/wav", "audioChunks" to chunks.size, "createdAt" to FieldValue.serverTimestamp()
        )
    )
    chunks.forEachIndexed { i, c ->
        batch.set(db.collection("sharedReports").document(token).collection("audio").document(i.toString()), mapOf("data" to c, "ownerUid" to uid))
    }
    batch.commit().await()
}

@Composable
private fun Pick(label: String, value: String, options: List<String>, modifier: Modifier = Modifier, onPick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box(modifier) {
        Row(
            Modifier.fillMaxWidth().height(48.dp).clip(RPill).background(Color.White).clickable { open = true }.padding(horizontal = 16.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(value.ifBlank { label }, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = RInk, modifier = Modifier.weight(1f), maxLines = 1)
            Icon(Icons.Rounded.ExpandMore, contentDescription = null, tint = RMuted)
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            options.forEach { o -> DropdownMenuItem(text = { Text(o) }, onClick = { onPick(o); open = false }) }
        }
    }
}

/** Phone version of the web "Parent report": write in the parent's language, read aloud, share a link. */
@Composable
fun ReportsScreen(
    roster: List<StudentSummary>,
    classId: String?,
    cloudModel: String,
    modifier: Modifier = Modifier
) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var studentId by remember { mutableStateOf(roster.firstOrNull()?.id) }
    val student = roster.firstOrNull { it.id == studentId } ?: roster.firstOrNull()
    var lang by remember(student?.id) { mutableStateOf(student?.parentLang ?: "English") }
    var report by remember(student?.id, lang) { mutableStateOf<String?>(null) }
    var wav by remember(student?.id, lang) { mutableStateOf<ByteArray?>(null) }
    var link by remember(student?.id, lang) { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var player by remember { mutableStateOf<MediaPlayer?>(null) }
    var playing by remember { mutableStateOf(false) }
    DisposableEffect(Unit) { onDispose { player?.release() } }

    if (student == null) {
        Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("Parent report", fontSize = 28.sp, fontWeight = FontWeight.ExtraBold, color = RInk)
            Text("Add students first.", color = RMuted)
        }
        return
    }
    val graded = perfOf(student).count > 0

    Column(modifier.fillMaxWidth().verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Text("Parent report", fontSize = 28.sp, fontWeight = FontWeight.ExtraBold, color = RInk)

        Surface(shape = RCard, color = RFrame, modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Pick("Student", student.name, roster.map { it.name }, Modifier.weight(1.3f)) { n ->
                        roster.firstOrNull { it.name == n }?.let { studentId = it.id }
                    }
                    Pick("Language", lang, (LANGUAGE_CHOICES + lang).distinct(), Modifier.weight(1f)) { lang = it }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Button(
                        onClick = {
                            scope.launch {
                                error = null; busy = "report"; wav = null; link = null
                                runCatching { writeReport(cloudModel, student, lang) }
                                    .onSuccess { report = it }.onFailure { error = friendly(it) }
                                busy = null
                            }
                        },
                        enabled = busy == null && graded, shape = RPill,
                        colors = ButtonDefaults.buttonColors(containerColor = RCream, contentColor = RFrame, disabledContainerColor = Color(0xFF3A3A3C), disabledContentColor = Color(0xFF8E8E93)),
                        modifier = Modifier.weight(1f).height(48.dp)
                    ) {
                        if (busy == "report") CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = RFrame)
                        else Icon(Icons.Rounded.Translate, contentDescription = null, modifier = Modifier.size(17.dp))
                        Spacer(Modifier.width(6.dp)); Text("Write", fontWeight = FontWeight.Bold)
                    }
                    Button(
                        onClick = {
                            val text = report ?: return@Button
                            scope.launch {
                                error = null; busy = "voice"
                                runCatching {
                                    val tts = Firebase.remoteConfig.getString("tts_model").ifBlank { "gemini-3.8-flash-tts" }
                                    val audio = withContext(Dispatchers.Default) { speak(tts, text) }
                                    val uid = Firebase.auth.currentUser?.uid ?: error("Sign in first")
                                    val token = "${student.id}-${System.currentTimeMillis().toString(36)}"
                                    saveShared(uid, token, student.first, text, lang, audio)
                                    val url = "https://gradesnap-5a26a.web.app/?report=$token"
                                    if (classId != null) {
                                        Firebase.firestore.collection("classes").document(classId).collection("reports").document().set(
                                            mapOf(
                                                "studentId" to student.id, "studentName" to student.name, "language" to lang,
                                                "text" to text, "shareUrl" to url, "hasAudio" to true, "createdAt" to System.currentTimeMillis()
                                            )
                                        )
                                    }
                                    wav = audio; link = url
                                }.onFailure { error = friendly(it) }
                                busy = null
                            }
                        },
                        enabled = busy == null && report != null, shape = RPill,
                        colors = ButtonDefaults.buttonColors(containerColor = RMint, contentColor = RFrame, disabledContainerColor = Color(0xFF3A3A3C), disabledContentColor = Color(0xFF8E8E93)),
                        modifier = Modifier.weight(1f).height(48.dp)
                    ) {
                        if (busy == "voice") CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = RFrame)
                        else Icon(Icons.Rounded.VolumeUp, contentDescription = null, modifier = Modifier.size(17.dp))
                        Spacer(Modifier.width(6.dp)); Text("Voice + link", fontWeight = FontWeight.Bold)
                    }
                }
                if (!graded) Text("Grade a paper for ${student.first} first.", color = Color(0xFFA1A1AA), fontSize = 12.5.sp)
            }
        }

        error?.let {
            Surface(shape = RoundedCornerShape(14.dp), color = Color(0xFFFDECEA), modifier = Modifier.fillMaxWidth()) {
                Text(it, color = Color(0xFFB42318), fontSize = 13.sp, modifier = Modifier.padding(12.dp))
            }
        }

        if (busy == "report" || busy == "voice") {
            Surface(shape = RCard, color = Color.White, modifier = Modifier.fillMaxWidth()) {
                Text(if (busy == "report") "Writing in $lang…" else "Recording the voice note…", color = RMuted, modifier = Modifier.padding(18.dp))
            }
        }

        report?.let { text ->
            Surface(shape = RCard, color = Color.White, modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(text, fontSize = 15.sp, lineHeight = 23.sp, color = RInk)
                    wav?.let { bytes ->
                        Button(
                            onClick = {
                                if (playing) { player?.stop(); player?.release(); player = null; playing = false }
                                else {
                                    val f = File(ctx.cacheDir, "voice.wav").also { it.writeBytes(bytes) }
                                    player = MediaPlayer().apply {
                                        setDataSource(f.absolutePath); prepare(); start()
                                        setOnCompletionListener { playing = false }
                                    }
                                    playing = true
                                }
                            },
                            shape = RPill, colors = ButtonDefaults.buttonColors(containerColor = RInk, contentColor = Color.White),
                            modifier = Modifier.fillMaxWidth().height(48.dp)
                        ) {
                            Icon(if (playing) Icons.Rounded.Stop else Icons.Rounded.PlayArrow, contentDescription = null)
                            Spacer(Modifier.width(8.dp)); Text(if (playing) "Stop" else "Play voice note", fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }
        }

        link?.let { url ->
            Surface(shape = RCard, color = RMint, modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(url, fontSize = 12.5.sp, color = Color(0xFF14532D), maxLines = 2)
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        OutlinedButton(
                            onClick = {
                                (ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("report", url))
                            },
                            shape = RPill, modifier = Modifier.weight(1f).height(46.dp)
                        ) { Icon(Icons.Rounded.ContentCopy, contentDescription = null, modifier = Modifier.size(16.dp)); Spacer(Modifier.width(6.dp)); Text("Copy") }
                        Button(
                            onClick = {
                                ctx.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).apply { type = "text/plain"; putExtra(Intent.EXTRA_TEXT, url) }, "Send to parent"))
                            },
                            shape = RPill, colors = ButtonDefaults.buttonColors(containerColor = RInk, contentColor = Color.White),
                            modifier = Modifier.weight(1f).height(46.dp)
                        ) { Icon(Icons.Rounded.Share, contentDescription = null, modifier = Modifier.size(16.dp)); Spacer(Modifier.width(6.dp)); Text("Send") }
                    }
                }
            }
        }
        Spacer(Modifier.height(96.dp))
    }
}

/** Phone version of the web "Class summary": what to reteach. */
@Composable
fun SummaryScreen(roster: List<StudentSummary>, cloudModel: String, modifier: Modifier = Modifier) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var common by remember { mutableStateOf<List<Triple<String, String, Int>>>(emptyList()) }
    var reteach by remember { mutableStateOf<List<String>>(emptyList()) }
    var help by remember { mutableStateOf<List<String>>(emptyList()) }
    var done by remember { mutableStateOf(false) }
    val graded = roster.filter { perfOf(it).count > 0 }

    Column(modifier.fillMaxWidth().verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Class summary", fontSize = 28.sp, fontWeight = FontWeight.ExtraBold, color = RInk, modifier = Modifier.weight(1f))
        }
        Button(
            onClick = {
                scope.launch {
                    error = null; busy = true
                    runCatching {
                        val data = JSONArray(graded.map { s ->
                            JSONObject(mapOf(
                                "name" to s.name, "latestPct" to (perfOf(s).latest ?: 0),
                                "mistakes" to JSONArray(s.mistakes.map { JSONObject(mapOf("id" to it.id, "skillCode" to it.skill, "expected" to it.expected, "got" to it.got)) })
                            ))
                        })
                        val prompt = listOf(
                            "You summarize class performance for a teacher using ONLY the provided submissions and curriculum skills.",
                            "Skills: ${JSONObject(SKILL_DESC)}",
                            "Student submissions: $data",
                            "Return up to 4 commonMistakes, up to 3 reteachSkills (include skill code), and studentsNeedingHelp (names).",
                            "Reply with JSON only: {\"commonMistakes\": [{\"questionId\": \"..\", \"pattern\": \"..\", \"count\": 0}], \"reteachSkills\": [\"..\"], \"studentsNeedingHelp\": [\"..\"]}"
                        ).joinToString("\n")
                        val res = withCloudRetry { textModel(cloudModel).generateContent(prompt) }
                        val o = JSONObject(res.text.orEmpty().let { it.substring(it.indexOf('{'), it.lastIndexOf('}') + 1) })
                        common = o.optJSONArray("commonMistakes")?.let { a -> (0 until a.length()).map { a.getJSONObject(it) }.map { Triple(it.optString("questionId"), it.optString("pattern"), it.optInt("count")) } }.orEmpty()
                        reteach = o.optJSONArray("reteachSkills")?.let { a -> (0 until a.length()).map { a.getString(it) } }.orEmpty()
                        help = o.optJSONArray("studentsNeedingHelp")?.let { a -> (0 until a.length()).map { a.getString(it) } }.orEmpty()
                        done = true
                    }.onFailure { error = friendly(it) }
                    busy = false
                }
            },
            enabled = !busy && graded.isNotEmpty(), shape = RPill,
            colors = ButtonDefaults.buttonColors(containerColor = RInk, contentColor = Color.White),
            modifier = Modifier.fillMaxWidth().height(52.dp)
        ) {
            if (busy) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = Color.White)
            else Icon(Icons.Rounded.BarChart, contentDescription = null, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp)); Text("Analyze class", fontWeight = FontWeight.Bold)
        }
        if (graded.isEmpty()) Text("Grade some papers first.", color = RMuted)
        error?.let {
            Surface(shape = RoundedCornerShape(14.dp), color = Color(0xFFFDECEA), modifier = Modifier.fillMaxWidth()) {
                Text(it, color = Color(0xFFB42318), fontSize = 13.sp, modifier = Modifier.padding(12.dp))
            }
        }
        if (busy) Surface(shape = RCard, color = Color.White, modifier = Modifier.fillMaxWidth()) { Text("Reading ${graded.size} students…", color = RMuted, modifier = Modifier.padding(18.dp)) }
        if (done && !busy) {
            Surface(shape = RCard, color = Color.White, modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Common mistakes", fontWeight = FontWeight.Bold, fontSize = 16.sp, color = RInk)
                    common.forEach { (q, p, n) ->
                        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(RWarn).padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text("Q${q.removePrefix("Q")} · $p", fontSize = 13.sp, color = RInk, modifier = Modifier.weight(1f))
                            Text("$n", fontWeight = FontWeight.Bold, fontSize = 13.sp, color = Color(0xFF8A4B08))
                        }
                    }
                }
            }
            Surface(shape = RCard, color = RMint, modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("Reteach next", fontWeight = FontWeight.Bold, fontSize = 16.sp, color = RInk)
                    reteach.forEach { Text("• $it", fontSize = 14.sp, color = RInk) }
                }
            }
            Surface(shape = RCard, color = RCream, modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("Needs support", fontWeight = FontWeight.Bold, fontSize = 16.sp, color = RInk)
                    help.forEach { Text("• $it", fontSize = 14.sp, color = RInk) }
                }
            }
        }
        Spacer(Modifier.height(96.dp))
    }
}

@Suppress("unused")
private val keepColors = listOf(RField, RSky, RLilac)
