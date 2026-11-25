package com.gradesnap.app

import android.graphics.Bitmap
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.google.firebase.ai.type.content
import org.json.JSONObject

/** Essay / open-ended mode: the cloud reads the writing and gives a score out of 10 with feedback (same as the web). */
data class EssayResult(val score: Int, val summary: String, val strengths: List<String>, val improvements: List<String>, val fixes: List<String>, val studentName: String = "", val topic: String = "")

suspend fun gradeEssay(bitmap: Bitmap, cloudModel: String, rubric: String = ""): EssayResult {
    val scale = 1024f / maxOf(bitmap.width, bitmap.height).coerceAtLeast(1)
    val small = if (scale < 1f) Bitmap.createScaledBitmap(bitmap, (bitmap.width * scale).toInt().coerceAtLeast(1), (bitmap.height * scale).toInt().coerceAtLeast(1), true) else bitmap
    val prompt = listOf(
        "You are a supportive K-12 teacher grading an open-ended student worksheet, paragraph, or essay photo.",
        "Read the student's actual writing from the image carefully. Do NOT invent content that is not in the photo.",
        if (rubric.isBlank()) "Auto-detect the topic and grade fairly out of 10 on clarity, accuracy, and language." else "Teacher rubric / topic focus: $rubric",
        "Return score as an integer from 0 to 10, a 2-sentence summary, 2 strengths, 2 concrete improvements, and up to 3 grammar/spelling fixes.",
        "Also give studentName (the name written on the page, or empty) and detectedTopic.",
        "Reply with JSON only: {\"studentName\": \"..\", \"detectedTopic\": \"..\", \"score\": 0, \"summary\": \"...\", \"strengths\": [\"..\"], \"improvements\": [\"..\"], \"fixes\": [\"..\"]}"
    ).joinToString("\n")
    val res = withCloudRetry { textModel(cloudModel).generateContent(content { image(small); text(prompt) }) }
    val raw = res.text.orEmpty()
    val o = JSONObject(raw.substring(raw.indexOf('{'), raw.lastIndexOf('}') + 1))
    fun list(k: String) = o.optJSONArray(k)?.let { a -> (0 until a.length()).map { a.getString(it) } }.orEmpty()
    return EssayResult(o.optInt("score").coerceIn(0, 10), o.optString("summary"), list("strengths"), list("improvements"), list("fixes"), o.optString("studentName"), o.optString("detectedTopic"))
}

@Composable
fun EssayCard(
    r: EssayResult?, error: String?, index: Int,
    roster: List<StudentSummary>, picked: StudentSummary?, saved: Boolean,
    onPick: (StudentSummary) -> Unit, onSave: () -> Unit
) {
    Surface(shape = RoundedCornerShape(24.dp), color = Color.White, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Page $index", fontWeight = FontWeight.Bold, fontSize = 16.sp, color = Color(0xFF0F1115), modifier = Modifier.weight(1f))
                when {
                    r != null -> Surface(shape = RoundedCornerShape(999.dp), color = Color(0xFFDFF1E3)) {
                        Text("${r.score}/10", Modifier.padding(horizontal = 12.dp, vertical = 5.dp), fontWeight = FontWeight.ExtraBold, color = Color(0xFF14532D))
                    }
                    error == null -> CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                }
            }
            if (error != null) Text(error, color = Color(0xFFB42318), fontSize = 13.sp)
            if (r != null) {
                Text(r.summary, fontSize = 14.sp, color = Color(0xFF0F1115))
                r.strengths.forEach { Text("+ $it", fontSize = 13.sp, color = Color(0xFF14532D)) }
                r.improvements.forEach { Text("→ $it", fontSize = 13.sp, color = Color(0xFF8A4B08)) }
                if (r.fixes.isNotEmpty()) Text("Fix: " + r.fixes.joinToString(" · "), fontSize = 12.5.sp, color = Color(0xFF6B7280))
                var menu by remember { mutableStateOf(false) }
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.weight(1f)) {
                        OutlinedButton(onClick = { menu = true }, enabled = !saved, modifier = Modifier.fillMaxWidth()) {
                            Text(picked?.name ?: "Choose student", maxLines = 1)
                        }
                        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                            roster.forEach { s -> DropdownMenuItem(text = { Text(s.name) }, onClick = { onPick(s); menu = false }) }
                        }
                    }
                    Button(onClick = onSave, enabled = !saved && picked != null, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0F1115))) {
                        Text(if (saved) "Saved" else "Save", fontWeight = FontWeight.Bold)
                    }
                }
            }
        }
    }
}
