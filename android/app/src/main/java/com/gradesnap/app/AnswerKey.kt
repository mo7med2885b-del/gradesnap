package com.gradesnap.app

import android.graphics.Bitmap
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.foundation.clickable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.google.firebase.Firebase
import com.google.firebase.ai.InferenceMode
import com.google.firebase.ai.OnDeviceConfig
import com.google.firebase.ai.ai
import com.google.firebase.ai.type.GenerativeBackend
import com.google.firebase.ai.type.PublicPreviewAPI
import com.google.firebase.ai.type.content
import com.google.firebase.ai.type.generationConfig
import org.json.JSONObject

/** The approved key. Same document as the web: classes/{classId}/answerKey/current. source "ai" = drafted, then approved. */
data class SavedKey(val items: List<KeyItem>, val source: String = "teacher")

fun keyToMap(key: SavedKey): Map<String, Any> = mapOf(
    "questions" to key.items.map { mapOf("id" to it.id, "prompt" to it.prompt, "correctAnswer" to it.answer, "points" to it.points, "skillCode" to it.skill, "type" to it.type) },
    "source" to key.source,
    "updatedAt" to System.currentTimeMillis()
)

/** Cleans a key from the database or the model: unique ids (the list needs them) and no missing fields. */
fun keyFromList(raw: List<Map<*, *>>): List<KeyItem> {
    val seen = mutableSetOf<String>()
    return raw.take(60).mapIndexed { i, q ->
        // JSON null from the model arrives as JSONObject.NULL, which prints as "null".
        fun text(k: String) = q[k]?.takeIf { it !== JSONObject.NULL }?.toString()?.trim().orEmpty()
        var id = text("id").replace(Regex("^(question|q)\\s*", RegexOption.IGNORE_CASE), "").trimEnd('.', ')', ':').ifBlank { "${i + 1}" }
        while (!seen.add(id)) id += "b"
        KeyItem(
            id = id,
            answer = text("correctAnswer"),
            points = (q["points"] as? Number)?.toInt()?.coerceAtLeast(1) ?: 1,
            skill = text("skillCode").ifBlank { "GEN" },
            type = text("type").takeIf { it in TYPE_LABELS.keys } ?: "exact",
            prompt = text("prompt")
        )
    }
}

fun missingAnswers(key: List<KeyItem>) = key.count { it.type != "rating" && it.answer.isBlank() }

/** Drafts a key from photos of a blank worksheet (cloud). The teacher must check and approve it before it is used. */
@OptIn(PublicPreviewAPI::class)
suspend fun draftAnswerKey(pages: List<Bitmap>, cloudModel: String): List<KeyItem> {
    val prompt = listOf(
        "You prepare the answer key of a worksheet for a teacher, from the photo(s) of the worksheet.",
        "List every question in page order. id = the printed question number. prompt = the printed question.",
        "Solve each question yourself. Ignore any handwriting or filled-in answers on the page.",
        "correctAnswer = the final answer only, no working. Simplify fractions (like 3/4). For multiple choice give only the letter. For open questions give a short model answer.",
        "type: exact (number, word, fraction), choice (multiple choice), open (sentence answer), rating (opinion scale, leave correctAnswer empty).",
        "skillCode: M5.MUL, M5.DIV, M5.FRC or M5.DEC when it fits, otherwise a topic name of one or two words.",
        "If you cannot read a question or cannot answer it for sure, leave correctAnswer empty. Never invent questions.",
        "Reply with JSON only: {\"questions\": [{\"id\": \"1\", \"prompt\": \"..\", \"correctAnswer\": \"..\", \"type\": \"exact\", \"skillCode\": \"..\"}]}"
    ).joinToString("\n")
    val model = Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(
        modelName = cloudModel,
        generationConfig = generationConfig { temperature = 0.0f; responseMimeType = "application/json" },
        onDeviceConfig = OnDeviceConfig(mode = InferenceMode.ONLY_IN_CLOUD)
    )
    val res = withCloudRetry {
        model.generateContent(content {
            pages.take(4).forEach { page ->
                val scale = 1600f / maxOf(page.width, page.height).coerceAtLeast(1)
                image(if (scale < 1f) Bitmap.createScaledBitmap(page, (page.width * scale).toInt().coerceAtLeast(1), (page.height * scale).toInt().coerceAtLeast(1), true) else page)
            }
            text(prompt)
        })
    }
    val raw = res.text.orEmpty()
    val list = JSONObject(raw.substring(raw.indexOf('{'), raw.lastIndexOf('}') + 1)).getJSONArray("questions")
    val items = keyFromList((0 until list.length()).map { i ->
        val o = list.getJSONObject(i)
        o.keys().asSequence().associateWith { o.get(it) }
    })
    if (items.isEmpty()) error("No questions found in this photo.")
    return items
}

val TYPE_LABELS = linkedMapOf("exact" to "Short", "choice" to "Choice", "rating" to "Rating", "open" to "Open")

/** Edit the teacher's answer key, or check an AI draft of it. Same idea as the web "Answer key" editor. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AnswerKeySheet(
    key: List<KeyItem>, status: String, isDraft: Boolean, drafting: Boolean, error: String?,
    onChange: (List<KeyItem>) -> Unit, onSnap: () -> Unit, onPick: () -> Unit,
    onApprove: () -> Unit, onDiscard: () -> Unit, onDismiss: () -> Unit
) {
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = Color.White) {
        Column(Modifier.padding(horizontal = 20.dp).imePadding(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Answer key", fontSize = 22.sp, fontWeight = FontWeight.ExtraBold, color = Color(0xFF0F1115), modifier = Modifier.weight(1f))
                FilledTonalButton(
                    onClick = { onChange(key + KeyItem((key.maxOfOrNull { it.id.toIntOrNull() ?: 0 } ?: 0).plus(1).toString(), "")) },
                    shape = RoundedCornerShape(999.dp)
                ) { Icon(Icons.Rounded.Add, contentDescription = null, modifier = Modifier.size(18.dp)); Spacer(Modifier.width(4.dp)); Text("Question") }
            }
            if (isDraft) {
                Surface(shape = RoundedCornerShape(14.dp), color = Color(0xFFFFF4DC), modifier = Modifier.fillMaxWidth()) {
                    Text("AI draft: check every answer. Pages are not marked with it until you approve.", Modifier.padding(12.dp), fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = Color(0xFF0F1115))
                }
            } else {
                Text("$status. Type the answers, or let AI draft them from a blank worksheet.", fontSize = 12.5.sp, color = Color(0xFF6B7280))
                if (drafting) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                        Spacer(Modifier.width(10.dp))
                        Text("Reading the worksheet…", fontSize = 13.sp, color = Color(0xFF0F1115))
                    }
                } else {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilledTonalButton(onClick = onSnap, shape = RoundedCornerShape(999.dp), modifier = Modifier.weight(1f)) { Text("Snap blank sheet") }
                        FilledTonalButton(onClick = onPick, shape = RoundedCornerShape(999.dp), modifier = Modifier.weight(1f)) { Text("Draft from photos") }
                    }
                }
            }
            error?.let { Text(it, fontSize = 13.sp, color = Color(0xFFB42318)) }
            LazyColumn(Modifier.weight(1f, fill = false).heightIn(max = 520.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                itemsIndexed(key, key = { _, k -> k.id }) { i, k ->
                    Column {
                    if (k.prompt.isNotBlank()) Text(k.prompt, fontSize = 12.sp, color = Color(0xFF6B7280), modifier = Modifier.padding(start = 42.dp))
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Q${k.id}", fontWeight = FontWeight.Bold, color = Color(0xFF6B7280), modifier = Modifier.width(34.dp))
                        var menu by remember { mutableStateOf(false) }
                        Box {
                            Surface(shape = RoundedCornerShape(999.dp), color = Color(0xFFF5F7FB), modifier = Modifier.clickable { menu = true }) {
                                Text(TYPE_LABELS[k.type] ?: "Short", Modifier.padding(horizontal = 10.dp, vertical = 8.dp), fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = Color(0xFF0F1115))
                            }
                            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                                TYPE_LABELS.forEach { (t, label) ->
                                    DropdownMenuItem(text = { Text(label) }, onClick = { onChange(key.toMutableList().also { it[i] = k.copy(type = t) }); menu = false })
                                }
                            }
                        }
                        OutlinedTextField(
                            value = k.answer, onValueChange = { v -> onChange(key.toMutableList().also { it[i] = k.copy(answer = v) }) },
                            singleLine = true, placeholder = { Text("Answer") }, isError = k.type != "rating" && k.answer.isBlank(), shape = RoundedCornerShape(16.dp), modifier = Modifier.weight(1f)
                        )
                        IconButton(onClick = { onChange(key.filterIndexed { j, _ -> j != i }) }) {
                            Icon(Icons.Rounded.Close, contentDescription = "Remove", tint = Color(0xFF6B7280))
                        }
                    }
                    }
                }
            }
            val missing = missingAnswers(key)
            if (isDraft && missing > 0) Text("Fill or remove $missing empty answer(s) to approve.", fontSize = 12.5.sp, color = Color(0xFF8A4B08))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (isDraft) OutlinedButton(onClick = onDiscard, shape = RoundedCornerShape(999.dp), modifier = Modifier.height(50.dp)) { Text("Discard") }
                Button(onClick = if (isDraft) onApprove else onDismiss, enabled = !isDraft || (key.isNotEmpty() && missing == 0),
                    shape = RoundedCornerShape(999.dp), modifier = Modifier.weight(1f).height(50.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0F1115))) { Text(if (isDraft) "Use this key" else "Done", fontWeight = FontWeight.Bold) }
            }
            Spacer(Modifier.height(16.dp))
        }
    }
}

/** Same blank worksheet the web "Print sheet" opens, printed or saved as PDF through Android's own print dialog. */
fun printWorksheet(context: android.content.Context) {
    val web = android.webkit.WebView(context)
    web.webViewClient = object : android.webkit.WebViewClient() {
        override fun onPageFinished(view: android.webkit.WebView, url: String?) {
            val pm = context.getSystemService(android.content.Context.PRINT_SERVICE) as android.print.PrintManager
            pm.print("GradeSnap worksheet", view.createPrintDocumentAdapter("GradeSnap worksheet"), android.print.PrintAttributes.Builder().build())
        }
    }
    web.loadUrl("https://gradesnap-5a26a.web.app/worksheet-template.html")
}
