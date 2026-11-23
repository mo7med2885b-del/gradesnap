package com.gradesnap.app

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

val TYPE_LABELS = linkedMapOf("exact" to "Short", "choice" to "Choice", "rating" to "Rating", "open" to "Open")

/** Edit the teacher's answer key: any number of questions, one answer each. Same idea as the web "Answer key" editor. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AnswerKeySheet(key: List<KeyItem>, onChange: (List<KeyItem>) -> Unit, onDismiss: () -> Unit) {
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = Color.White) {
        Column(Modifier.padding(horizontal = 20.dp).imePadding(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Answer key", fontSize = 22.sp, fontWeight = FontWeight.ExtraBold, color = Color(0xFF0F1115), modifier = Modifier.weight(1f))
                FilledTonalButton(
                    onClick = { onChange(key + KeyItem((key.maxOfOrNull { it.id.toIntOrNull() ?: 0 } ?: 0).plus(1).toString(), "")) },
                    shape = RoundedCornerShape(999.dp)
                ) { Icon(Icons.Rounded.Add, contentDescription = null, modifier = Modifier.size(18.dp)); Spacer(Modifier.width(4.dp)); Text("Question") }
            }
            LazyColumn(Modifier.weight(1f, fill = false).heightIn(max = 520.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                itemsIndexed(key, key = { _, k -> k.id }) { i, k ->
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
                            singleLine = true, placeholder = { Text("Answer") }, shape = RoundedCornerShape(16.dp), modifier = Modifier.weight(1f)
                        )
                        IconButton(onClick = { onChange(key.filterIndexed { j, _ -> j != i }) }) {
                            Icon(Icons.Rounded.Close, contentDescription = "Remove", tint = Color(0xFF6B7280))
                        }
                    }
                }
            }
            Button(onClick = onDismiss, shape = RoundedCornerShape(999.dp), modifier = Modifier.fillMaxWidth().height(50.dp),
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0F1115))) { Text("Done", fontWeight = FontWeight.Bold) }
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
