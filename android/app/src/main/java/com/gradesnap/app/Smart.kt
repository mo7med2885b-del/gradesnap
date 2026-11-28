package com.gradesnap.app

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Cloud
import androidx.compose.material.icons.rounded.Memory
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.google.firebase.Firebase
import com.google.firebase.ai.InferenceMode
import com.google.firebase.ai.OnDeviceConfig
import com.google.firebase.ai.OnDeviceModelOption
import com.google.firebase.ai.ai
import com.google.firebase.ai.type.GenerativeBackend
import com.google.firebase.ai.type.PublicPreviewAPI
import com.google.firebase.ai.type.generationConfig
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.math.abs
import kotlin.math.sin

/*
 * Hybrid text: the app computes the facts, Gemini Nano only words them, the cloud takes over when needed.
 * Tested on the S25 Ultra: English, Spanish, French, Arabic and Hindi were good on-device; Swahili was not.
 */
private val NANO_LANGUAGES = setOf("English", "Spanish", "French", "Arabic", "Hindi")
private val SKILL_NAMES = mapOf("M5.MUL" to "multiplication", "M5.DIV" to "division", "M5.FRC" to "fractions", "M5.DEC" to "decimals")

fun skillName(code: String) = SKILL_NAMES[code] ?: code

data class Written(val text: String, val onDevice: Boolean)

@OptIn(PublicPreviewAPI::class)
private suspend fun nano(prompt: String): String? {
    for (option in listOf(OnDeviceModelOption.PREVIEW_FAST, OnDeviceModelOption.STABLE)) {
        try {
            val model = Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(
                modelName = "gemini-3.5-flash-lite",
                onDeviceConfig = OnDeviceConfig(mode = InferenceMode.ONLY_ON_DEVICE, modelOption = option, maxOutputTokens = 256, temperature = 0.0f, topK = 1)
            )
            val text = withTimeoutOrNull(20_000) { model.generateContent(prompt).text?.trim() }
            if (!text.isNullOrBlank()) return text
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // not available on this phone: try the next option, then the cloud
        }
    }
    return null
}

@OptIn(PublicPreviewAPI::class)
private suspend fun cloud(model: String, prompt: String): String = withCloudRetry {
    Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(
        modelName = model,
        generationConfig = generationConfig { temperature = 0.2f },
        onDeviceConfig = OnDeviceConfig(mode = InferenceMode.ONLY_IN_CLOUD)
    ).generateContent(prompt).text?.trim().orEmpty().ifBlank { error("Empty reply") }
}

/** Every number in the facts must survive, and no template placeholders may appear. */
private fun grounded(source: String, out: String): Boolean {
    val latin = out.map { c -> if (c in '٠'..'٩') '0' + (c - '٠') else if (c in '०'..'९') '0' + (c - '०') else c }.joinToString("")
    return '[' !in out && Regex("\\d+").findAll(source).all { it.value in latin }
}

private suspend fun word(facts: String, prompt: String, language: String, cloudModel: String, mustKeep: List<String> = emptyList()): Written {
    if (language in NANO_LANGUAGES) {
        nano(prompt)?.takeIf { out -> grounded(facts, out) && mustKeep.all { out.contains(it, ignoreCase = true) } }?.let { return Written(it, true) }
    }
    return Written(cloud(cloudModel, prompt), false)
}

/** The facts of a parent report, built in code from the saved grades. */
fun reportFacts(s: StudentSummary): String {
    val first = s.first
    val lines = mutableListOf("$first scored ${perfOf(s).latest ?: 0}% on the latest maths worksheet.")
    val m = s.mistakes.firstOrNull()
    // Never praise the same skill the report asks the child to practise.
    val strong = s.skills.entries.filter { it.value >= 80 && it.key.startsWith("M5") && it.key != m?.skill }.maxByOrNull { it.value }
    strong?.let { lines += "$first did well in ${skillName(it.key)}." }
    if (m == null) {
        lines += "Every answer was right. Well done!"
    } else if (m.got == "Needs revision") {
        lines += "To improve: ${m.expected}"
    } else {
        lines += "$first needs more practice in ${skillName(m.skill)}: on question ${m.id} the answer is ${m.expected}, and $first wrote ${m.got.ifBlank { "nothing" }}."
        lines += "At home, you can practise a few ${skillName(m.skill)} questions together for ten minutes."
    }
    return lines.joinToString("\n")
}

suspend fun writeParentReport(s: StudentSummary, language: String, cloudModel: String): Written {
    val facts = reportFacts(s)
    val prompt = listOf(
        if (language == "English") "Rewrite these sentences as one warm note to the child's parent in simple English."
        else "Translate these sentences into natural $language for the child's parent.",
        "Keep every fact and number exactly. Add nothing: no greeting name, no placeholders, no extra advice.",
        facts,
        "Reply with the note only."
    ).joinToString("\n")
    return word(facts, prompt, language, cloudModel)
}

data class ClassStats(val common: List<Triple<String, String, Int>>, val reteach: List<String>, val help: List<String>, val planFacts: String)

/** Exact counting: no model is needed to know what the class got wrong. */
fun classStats(roster: List<StudentSummary>): ClassStats {
    val graded = roster.filter { perfOf(it).count > 0 }
    val mistakes = graded.flatMap { s -> s.mistakes.filter { it.got != "Needs revision" } }
    val common = mistakes.groupBy { it.id to it.skill }.entries
        .sortedByDescending { it.value.size }.take(4)
        .map { Triple(it.key.first, skillName(it.key.second), it.value.size) }
    val reteach = mistakes.groupingBy { skillName(it.skill) }.eachCount().entries.sortedByDescending { it.value }.take(3).map { it.key }
    val help = graded.filter { (perfOf(it).latest ?: 100) < 70 }.sortedBy { perfOf(it).latest }.map { it.name }
    val plan = listOfNotNull(
        reteach.firstOrNull()?.let { r -> "Tomorrow, spend ten minutes on $r" + (common.firstOrNull { it.second == r }?.let { ", starting with question ${it.first}." } ?: ".") },
        if (help.isNotEmpty()) "Check in with ${help.joinToString(" and ")}." else "Everyone is at 70% or above."
    ).joinToString(" ")
    return ClassStats(common, reteach, help, plan)
}

suspend fun writeClassPlan(stats: ClassStats, cloudModel: String): Written {
    val prompt = "Rewrite this lesson plan note for a teacher in two short, friendly sentences. Keep every name, number and topic. Add nothing.\n${stats.planFacts}\nReply with the note only."
    val keep = stats.reteach.take(1) + stats.help + if (stats.reteach.isNotEmpty()) listOf("ten minutes") else emptyList()
    return word(stats.planFacts, prompt, "English", cloudModel, keep)
}

@Composable
fun EngineBadge(onDevice: Boolean, modifier: Modifier = Modifier) {
    Surface(shape = RoundedCornerShape(999.dp), color = if (onDevice) Color(0xFFDFF1E3) else Color(0xFFDCEBFB), modifier = modifier) {
        Row(Modifier.padding(horizontal = 10.dp, vertical = 5.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
            val tint = if (onDevice) Color(0xFF0D7A5F) else Color(0xFF1F5C8B)
            Icon(if (onDevice) Icons.Rounded.Memory else Icons.Rounded.Cloud, contentDescription = null, tint = tint, modifier = Modifier.size(14.dp))
            Text(if (onDevice) "On this phone · \$0" else "Cloud", fontSize = 12.sp, fontWeight = FontWeight.Bold, color = tint)
        }
    }
}

/** The same kind of live progress as grading: what is happening now, step by step, with a timer. */
@Composable
fun AiProgress(icon: ImageVector, title: String, steps: List<String>, voice: Boolean = false, modifier: Modifier = Modifier) {
    var seconds by remember(title) { mutableIntStateOf(0) }
    LaunchedEffect(title) { while (true) { delay(1000); seconds++ } }
    // Steps move on while waiting; the last one stays active until the work is really done.
    val step = (seconds / (if (voice) 4 else 2)).coerceAtMost(steps.size - 1)
    val t = rememberInfiniteTransition(label = "ai")
    val phase by t.animateFloat(0f, 1f, infiniteRepeatable(tween(1300, easing = LinearEasing), RepeatMode.Restart), label = "phase")

    Surface(shape = RoundedCornerShape(24.dp), color = Color.White, modifier = modifier.fillMaxWidth()) {
        Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Box(Modifier.size(48.dp).clip(RoundedCornerShape(16.dp)).background(Color(0xFFE7E0F7)), contentAlignment = Alignment.Center) {
                    Icon(icon, contentDescription = null, tint = Color(0xFF0F1115), modifier = Modifier.size((22 + 5 * abs(sin(phase * Math.PI))).toFloat().dp))
                }
                Text(title, fontSize = 17.sp, fontWeight = FontWeight.ExtraBold, color = Color(0xFF0F1115), modifier = Modifier.weight(1f))
                Text("${seconds}s", fontSize = 12.5.sp, color = Color(0xFF6B7280))
            }
            Canvas(Modifier.fillMaxWidth().height(if (voice) 44.dp else 8.dp)) {
                if (voice) {
                    val bars = 34
                    val w = size.width / (bars * 1.6f)
                    for (i in 0 until bars) {
                        val h = size.height * (0.2f + 0.8f * abs(sin((i * 0.55f + phase * 2 * Math.PI.toFloat()))) * (0.55f + 0.45f * abs(sin(i * 0.21f))))
                        drawRoundRect(Color(0xFF0F1115), Offset(i * w * 1.6f, (size.height - h) / 2), Size(w, h), CornerRadius(w / 2))
                    }
                } else {
                    val r = CornerRadius(size.height / 2)
                    drawRoundRect(Color(0xFFF5F7FB), cornerRadius = r)
                    val w = size.width * 0.35f
                    val x = -w + (size.width + w) * phase
                    drawRoundRect(Color(0xFF0F1115), Offset(x.coerceAtLeast(0f), 0f), Size((x + w).coerceAtMost(size.width) - x.coerceAtLeast(0f), size.height), r)
                }
            }
            steps.forEachIndexed { i, s ->
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Box(
                        Modifier.size(20.dp).clip(CircleShape).background(if (i < step) Color(0xFF0D7A5F) else if (i == step) Color(0xFFF8F0D4) else Color(0xFFF5F7FB)),
                        contentAlignment = Alignment.Center
                    ) {
                        if (i < step) Icon(Icons.Rounded.Check, contentDescription = null, tint = Color.White, modifier = Modifier.size(13.dp))
                        else if (i == step) CircularProgressIndicator(Modifier.size(12.dp), strokeWidth = 2.dp, color = Color(0xFF0F1115))
                    }
                    Text(s, fontSize = 13.5.sp, color = if (i <= step) Color(0xFF0F1115) else Color(0xFF9CA3AF), fontWeight = if (i == step) FontWeight.Bold else FontWeight.Normal)
                }
            }
        }
    }
}
