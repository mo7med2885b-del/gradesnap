package com.gradesnap.app

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import java.text.DateFormat
import java.util.Date

// Same tokens as the web app.
private val SInk = Color(0xFF0F1115)
private val SFrame = Color(0xFF1C1C1E)
private val SMuted = Color(0xFF6B7280)
private val SField = Color(0xFFF5F7FB)
private val SLilac = Color(0xFFE7E0F7)
private val SMint = Color(0xFFDFF1E3)
private val SCream = Color(0xFFF8F0D4)
private val SSky = Color(0xFFDCEBFB)
private val SWarn = Color(0xFFFFF5E1)
private val SWarnText = Color(0xFF8A4B08)
private val SGreen = Color(0xFF0D7A5F)
private val SBlue = Color(0xFF1F5685)
private val SPill = RoundedCornerShape(999.dp)

val AVATAR_IDS = (1..14).map { "a%02d".format(it) }
private val AVATAR_RES = mapOf(
    "a01" to R.drawable.avatar_a01, "a02" to R.drawable.avatar_a02, "a03" to R.drawable.avatar_a03,
    "a04" to R.drawable.avatar_a04, "a05" to R.drawable.avatar_a05, "a06" to R.drawable.avatar_a06,
    "a07" to R.drawable.avatar_a07, "a08" to R.drawable.avatar_a08, "a09" to R.drawable.avatar_a09,
    "a10" to R.drawable.avatar_a10, "a11" to R.drawable.avatar_a11, "a12" to R.drawable.avatar_a12,
    "a13" to R.drawable.avatar_a13, "a14" to R.drawable.avatar_a14
)
val LANGUAGE_CHOICES = listOf("English", "Arabic", "French", "Swahili", "Hindi", "Spanish", "Portuguese", "Urdu", "Bengali", "Hausa", "Yoruba", "Amharic")

/** Same stable pick as the web app, so a student looks the same on both. */
fun avatarIdFor(id: String, avatar: String?): String {
    if (avatar != null && avatar in AVATAR_IDS) return avatar
    var h = 0L
    for (c in id) h = (h * 31 + c.code) and 0xFFFFFFFFL
    return AVATAR_IDS[(h % AVATAR_IDS.size).toInt()]
}

fun nextAvatar(used: List<String?>): String = AVATAR_IDS.firstOrNull { it !in used } ?: AVATAR_IDS[used.size % AVATAR_IDS.size]

data class HistoryPt(val pct: Int, val whenMs: Long, val title: String, val engine: String, val score: String)
data class Mistake(val id: String, val got: String, val expected: String, val skill: String)

data class StudentSummary(
    val id: String,
    val name: String,
    val parentLang: String,
    val scorePct: Int,
    val avatar: String? = null,
    val first: String = name.substringBefore(' '),
    val last: String = name.substringAfter(' ', ""),
    val history: List<HistoryPt> = emptyList(),
    val mistakes: List<Mistake> = emptyList(),
    val skills: Map<String, Int> = emptyMap()
)

enum class Status(val label: String) { NEW("Not graded"), HELP("Needs help"), UP("Improving"), DOWN("Slipping"), STEADY("On track") }

class Perf(val latest: Int?, val delta: Int, val avg: Int?, val status: Status, val count: Int)

fun perfOf(s: StudentSummary): Perf {
    val v = s.history.map { it.pct }
    val latest = v.lastOrNull()
    val delta = if (v.size > 1) v.last() - v[v.size - 2] else 0
    val status = when {
        latest == null -> Status.NEW
        latest < 70 -> Status.HELP
        delta >= 5 -> Status.UP
        delta <= -5 -> Status.DOWN
        else -> Status.STEADY
    }
    return Perf(latest, delta, if (v.isEmpty()) null else v.average().toInt(), status, v.size)
}

private val SAMPLE_BASE = listOf(
    Triple("s01 Amina Hassan", "Arabic", "a01"), Triple("s02 Mateo Rivera", "Spanish", "a04"),
    Triple("s03 Chloé Dubois", "French", "a09"), Triple("s04 Juma Ochieng", "Swahili", "a02"),
    Triple("s05 Priya Nair", "Hindi", "a11"), Triple("s06 Omar Kamel", "Arabic", "a06"),
    Triple("s07 Sofia Morales", "Spanish", "a07"), Triple("s08 Liam Carter", "English", "a08"),
    Triple("s09 Nadia Bennani", "French", "a13"), Triple("s10 Zainab Mwangi", "Swahili", "a03")
)
private val SAMPLE_PCT = listOf(80, 60, 90, 50, 85, 70, 95, 65, 75, 55)

/** The built-in demo class, with the same seeded history as the web sample. */
val SAMPLE_ROSTER: List<StudentSummary> = SAMPLE_BASE.mapIndexed { i, (idName, lang, av) ->
    val id = idName.substringBefore(' ')
    val name = idName.substringAfter(' ')
    val b = SAMPLE_PCT[i]
    val pcts = listOf(maxOf(35, b - 15), maxOf(40, b - 5), b, minOf(100, b + if (i % 2 == 0) 5 else -5))
    val labels = listOf("Wk 1", "Wk 2", "Wk 3", "Quiz 1")
    StudentSummary(
        id = id, name = name, parentLang = lang, scorePct = pcts.last(), avatar = av,
        history = pcts.mapIndexed { k, p -> HistoryPt(p, 0L, labels[k], "", "") },
        mistakes = if (b < 85) listOf(Mistake("7", "2/6", "3/4", "M5.FRC"), Mistake("10", "3.1", "3.5", "M5.DEC")) else listOf(Mistake("8", "3/6", "1/2", "M5.FRC")),
        skills = mapOf("M5.MUL" to minOf(100, b + 12), "M5.DIV" to minOf(100, b + 4), "M5.FRC" to maxOf(30, b - 18), "M5.DEC" to maxOf(40, b - 8))
    )
}

/** Builds each student's history, skills and mistakes from the saved pages (the same documents the web app writes). */
@Suppress("UNCHECKED_CAST")
fun buildRoster(base: List<RosterStudent>, subs: List<Map<String, Any?>>): List<StudentSummary> = base.map { b ->
    val mine = subs.filter { it["studentId"] == b.id }
    val hist = mine.map {
        HistoryPt(
            pct = (it["pct"] as? Number)?.toInt() ?: 0,
            whenMs = (it["gradedAt"] as? Number)?.toLong() ?: 0L,
            title = it["title"] as? String ?: "Worksheet",
            engine = it["engine"] as? String ?: "",
            score = "${fmtScore((it["score"] as? Number)?.toDouble() ?: 0.0)}/${(it["maxScore"] as? Number)?.toInt() ?: 0}"
        )
    }
    val last = mine.lastOrNull()
    val mistakes = (last?.get("answers") as? List<Map<String, Any?>>).orEmpty().filter { it["correct"] != true }.take(8).map {
        Mistake(it["id"] as? String ?: "", it["studentAnswer"] as? String ?: "", it["expected"] as? String ?: "", it["skillCode"] as? String ?: "")
    }
    val totals = mutableMapOf<String, IntArray>()
    mine.filter { it["title"] != "Essay" }.forEach { s ->
        (s["answers"] as? List<Map<String, Any?>>)?.forEach { a ->
            val c = totals.getOrPut(a["skillCode"] as? String ?: "GEN") { IntArray(2) }
            c[1]++; if (a["correct"] == true) c[0]++
        }
    }
    StudentSummary(
        id = b.id, name = b.fullName, parentLang = b.parentLanguage, scorePct = hist.lastOrNull()?.pct ?: -1,
        avatar = b.avatar, first = b.firstName, last = b.lastName, history = hist, mistakes = mistakes,
        skills = totals.mapValues { (_, v) -> v[0] * 100 / maxOf(1, v[1]) }
    )
}

@Composable
fun AvatarImage(s: StudentSummary, size: Dp) {
    Image(
        painter = painterResource(AVATAR_RES[avatarIdFor(s.id, s.avatar)] ?: R.drawable.avatar_a01),
        contentDescription = s.first,
        contentScale = ContentScale.Crop,
        modifier = Modifier.size(size).clip(RoundedCornerShape(size * 0.3f))
    )
}

@Composable
private fun Spark(values: List<Int>, color: Color, modifier: Modifier = Modifier.size(width = 56.dp, height = 22.dp)) {
    Canvas(modifier) {
        if (values.isEmpty()) return@Canvas
        val v = if (values.size == 1) listOf(values[0], values[0]) else values
        val pts = v.mapIndexed { i, p -> Offset(4f + i * (size.width - 8f) / (v.size - 1), size.height - 4f - (p.coerceIn(0, 100) / 100f) * (size.height - 8f)) }
        for (i in 0 until pts.size - 1) drawLine(color, pts[i], pts[i + 1], strokeWidth = 4f, cap = StrokeCap.Round)
        drawCircle(color, 6f, pts.last())
    }
}

@Composable
private fun TrendText(p: Perf) {
    val (txt, col) = when {
        p.status == Status.NEW || p.count < 2 -> "" to SMuted
        p.delta >= 3 -> "▲ +${p.delta}" to SGreen
        p.delta <= -3 -> "▼ ${p.delta}" to SWarnText
        else -> "• ${p.delta}" to SMuted
    }
    Text(txt, fontSize = 12.sp, fontWeight = FontWeight.Bold, color = col)
}

@Composable
fun StatusPill(p: Perf) {
    val (bg, fg) = when (p.status) {
        Status.HELP, Status.DOWN -> SWarn to SWarnText
        Status.UP -> SMint to Color(0xFF14532D)
        Status.STEADY -> SSky to SBlue
        Status.NEW -> SField to SMuted
    }
    Surface(shape = SPill, color = bg) {
        Text(p.status.label, Modifier.padding(horizontal = 10.dp, vertical = 4.dp), fontSize = 11.5.sp, fontWeight = FontWeight.Bold, color = fg)
    }
}

/** Student row, same as the web roster item. */
@Composable
fun StudentRow(s: StudentSummary, selected: Boolean = false, onClick: () -> Unit) {
    val p = perfOf(s)
    Row(
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(if (selected) SLilac else SField)
            .clickable(onClick = onClick).padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        AvatarImage(s, 46.dp)
        Column(Modifier.weight(1f)) {
            Text(s.name, fontWeight = FontWeight.Bold, fontSize = 14.5.sp, color = SInk, maxLines = 1)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(s.parentLang, fontSize = 12.sp, color = SMuted)
                TrendText(p)
            }
        }
        Spark(s.history.map { it.pct }, if (p.status == Status.HELP || p.status == Status.DOWN) SWarnText else SGreen)
        Surface(shape = SPill, color = when { p.latest == null -> Color.White; p.latest >= 70 -> SMint; else -> SWarn }) {
            Text(
                if (p.latest == null) "New" else "${p.latest}%", Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                fontWeight = FontWeight.ExtraBold, fontSize = 13.sp,
                color = when { p.latest == null -> SMuted; p.latest >= 70 -> Color(0xFF14532D); else -> SWarnText }
            )
        }
    }
}

private enum class Filter(val label: String) { ALL("All"), HELP("Needs help"), TRACK("On track"), NEW("New") }

/** The teacher's dashboard of students: filter, tap one for the full performance view, add more. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun StudentsScreen(
    roster: List<StudentSummary>,
    reports: List<Map<String, Any?>>,
    onAdd: () -> Unit,
    onEdit: (StudentSummary) -> Unit,
    onRemove: (StudentSummary) -> Unit,
    modifier: Modifier = Modifier
) {
    var filter by remember { mutableStateOf(Filter.ALL) }
    var openId by remember { mutableStateOf<String?>(null) }
    var query by remember { mutableStateOf("") }
    var sortBy by remember { mutableStateOf(0) } // 0 priority, 1 A-Z, 2 score

    fun inFilter(s: StudentSummary, f: Filter) = when (f) {
        Filter.ALL -> true
        Filter.HELP -> perfOf(s).status.let { it == Status.HELP || it == Status.DOWN }
        Filter.TRACK -> perfOf(s).status.let { it == Status.STEADY || it == Status.UP }
        Filter.NEW -> perfOf(s).status == Status.NEW
    }
    val rank = mapOf(Status.HELP to 0, Status.DOWN to 1, Status.NEW to 2, Status.STEADY to 3, Status.UP to 4)
    val base = roster.filter { inFilter(it, filter) && it.name.contains(query.trim(), ignoreCase = true) }
    val shown = when (sortBy) {
        1 -> base.sortedBy { it.name.lowercase() }
        2 -> base.sortedByDescending { perfOf(it).latest ?: -1 }
        else -> base.sortedWith(compareBy({ rank[perfOf(it).status] }, { perfOf(it).latest ?: 101 }))
    }

    Column(modifier, verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Students", fontSize = 28.sp, fontWeight = FontWeight.ExtraBold, color = SInk, modifier = Modifier.weight(1f))
            Button(
                onClick = onAdd, shape = SPill,
                colors = ButtonDefaults.buttonColors(containerColor = SInk, contentColor = Color.White),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp)
            ) {
                Icon(Icons.Rounded.PersonAdd, contentDescription = null, modifier = Modifier.size(17.dp))
                Spacer(Modifier.width(6.dp))
                Text("Add", fontWeight = FontWeight.Bold)
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(
                value = query, onValueChange = { query = it }, singleLine = true, placeholder = { Text("Search") },
                leadingIcon = { Icon(Icons.Rounded.Search, contentDescription = null) },
                shape = SPill, modifier = Modifier.weight(1f),
                colors = OutlinedTextFieldDefaults.colors(focusedContainerColor = Color.White, unfocusedContainerColor = Color.White, unfocusedBorderColor = Color.Transparent, focusedBorderColor = SInk)
            )
            Surface(shape = SPill, color = Color.White, modifier = Modifier.clickable { sortBy = (sortBy + 1) % 3 }) {
                Row(Modifier.padding(horizontal = 14.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Rounded.SwapVert, contentDescription = null, tint = SInk, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(4.dp))
                    Text(listOf("Priority", "A–Z", "Score")[sortBy], fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = SInk)
                }
            }
        }
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Filter.entries.forEach { f ->
                val n = roster.count { inFilter(it, f) }
                Surface(shape = SPill, color = if (filter == f) SInk else Color.White, modifier = Modifier.clickable { filter = f }) {
                    Text(
                        "${f.label} $n", Modifier.padding(horizontal = 14.dp, vertical = 8.dp), fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
                        color = if (filter == f) Color.White else SMuted
                    )
                }
            }
        }
        LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.weight(1f)) {
            if (shown.isEmpty()) item { Text("No students here.", color = SMuted, modifier = Modifier.padding(20.dp)) }
            items(shown, key = { it.id }) { s -> StudentRow(s, onClick = { openId = s.id }) }
            item { Spacer(Modifier.height(96.dp)) }
        }
    }

    val open = roster.firstOrNull { it.id == openId }
    if (open != null) {
        ModalBottomSheet(
            onDismissRequest = { openId = null },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = Color.White
        ) {
            StudentSheet(open, reports.filter { it["studentId"] == open.id }, onEdit = { openId = null; onEdit(open) }, onRemove = { openId = null; onRemove(open) })
        }
    }
}

@Composable
private fun StudentSheet(s: StudentSummary, reports: List<Map<String, Any?>>, onEdit: () -> Unit, onRemove: () -> Unit) {
    val p = perfOf(s)
    var confirm by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(bottom = 32.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            AvatarImage(s, 72.dp)
            Column(Modifier.weight(1f)) {
                Text(s.name, fontSize = 20.sp, fontWeight = FontWeight.ExtraBold, color = SInk)
                Text("Parents read ${s.parentLang}", fontSize = 12.5.sp, color = SMuted)
            }
            StatusPill(p)
        }

        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Kpi("Latest", p.latest?.let { "$it%" } ?: "–", Modifier.weight(1f))
            Kpi("Change", if (p.count < 2) "–" else (if (p.delta > 0) "+${p.delta}" else "${p.delta}"), Modifier.weight(1f))
            Kpi("Average", p.avg?.let { "$it%" } ?: "–", Modifier.weight(1f))
            Kpi("Pages", "${p.count}", Modifier.weight(1f))
        }

        if (p.count == 0) {
            Text("No grades yet.", color = SMuted, fontSize = 14.sp)
        } else {
            Block("Progress") {
                val pts = s.history.takeLast(6)
                Row(Modifier.fillMaxWidth().height(150.dp).clip(RoundedCornerShape(18.dp)).background(SField).padding(12.dp), horizontalArrangement = Arrangement.SpaceEvenly, verticalAlignment = Alignment.Bottom) {
                    pts.forEach { h ->
                        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Bottom, modifier = Modifier.fillMaxHeight()) {
                            Text("${h.pct}%", fontSize = 11.5.sp, fontWeight = FontWeight.Bold, color = SInk)
                            Spacer(Modifier.height(4.dp))
                            Box(
                                Modifier.width(26.dp).weight(1f, fill = false).height((70 * h.pct.coerceIn(5, 100) / 100f).dp)
                                    .clip(RoundedCornerShape(9.dp)).background(if (h.pct < 70) SWarnText else SFrame)
                            )
                            Spacer(Modifier.height(4.dp))
                            Text(shortDate(h), fontSize = 10.5.sp, color = SMuted, maxLines = 1)
                        }
                    }
                }
            }
            if (s.skills.isNotEmpty()) {
                Block("Skills") {
                    s.skills.forEach { (code, pct) ->
                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Row { Text(code, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, color = SInk, modifier = Modifier.weight(1f)); Text("$pct%", fontSize = 12.5.sp, fontWeight = FontWeight.Bold, color = if (pct < 65) SWarnText else SGreen) }
                            Box(Modifier.fillMaxWidth().height(8.dp).clip(SPill).background(SField)) {
                                Box(Modifier.fillMaxWidth(pct / 100f).fillMaxHeight().clip(SPill).background(if (pct < 65) SWarnText else SGreen))
                            }
                        }
                    }
                }
            }
            if (s.mistakes.isNotEmpty()) {
                Block("Practice next") {
                    s.mistakes.forEach { m ->
                        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(SWarn).padding(horizontal = 12.dp, vertical = 9.dp)) {
                            Text("${m.id} · wrote ${m.got.ifBlank { "blank" }}, expected ${m.expected}", fontSize = 13.sp, color = SInk, modifier = Modifier.weight(1f))
                            Text(m.skill, fontSize = 11.5.sp, color = SMuted)
                        }
                    }
                }
            }
            Block("History") {
                s.history.reversed().forEach { h ->
                    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(SField).padding(horizontal = 12.dp, vertical = 9.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text("${shortDate(h)} · ${h.title}", fontSize = 13.sp, color = SInk, modifier = Modifier.weight(1f))
                        if (h.engine.isNotEmpty()) Icon(if (h.engine == "on-device") Icons.Rounded.Memory else Icons.Rounded.Cloud, contentDescription = h.engine, tint = SMuted, modifier = Modifier.size(14.dp))
                        Spacer(Modifier.width(6.dp))
                        Text((if (h.score.isNotEmpty() && h.score != "0/0") "${h.score} · " else "") + "${h.pct}%", fontSize = 13.sp, fontWeight = FontWeight.Bold, color = SInk)
                    }
                }
            }
        }

        Block("Reports sent ${reports.size}") {
            if (reports.isEmpty()) Text("None yet. Write one on the web.", color = SMuted, fontSize = 13.sp)
            reports.sortedByDescending { (it["createdAt"] as? Number)?.toLong() ?: 0L }.forEach { r ->
                val ms = (r["createdAt"] as? Number)?.toLong() ?: 0L
                Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(SMint).padding(horizontal = 12.dp, vertical = 9.dp)) {
                    Text("${DateFormat.getDateInstance(DateFormat.MEDIUM).format(Date(ms))} · ${r["language"] ?: ""}", fontSize = 13.sp, color = SInk)
                }
            }
        }

        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedButton(onClick = onEdit, shape = SPill, modifier = Modifier.weight(1f).height(48.dp)) {
                Icon(Icons.Rounded.Edit, contentDescription = null, modifier = Modifier.size(16.dp)); Spacer(Modifier.width(6.dp)); Text("Edit")
            }
            Button(
                onClick = { if (confirm) onRemove() else confirm = true }, shape = SPill,
                colors = ButtonDefaults.buttonColors(containerColor = if (confirm) Color(0xFFFDECEA) else SField, contentColor = if (confirm) Color(0xFFB42318) else SInk),
                modifier = Modifier.weight(1f).height(48.dp)
            ) {
                Icon(Icons.Rounded.Delete, contentDescription = null, modifier = Modifier.size(16.dp)); Spacer(Modifier.width(6.dp)); Text(if (confirm) "Remove?" else "Remove")
            }
        }
    }
}

private fun shortDate(h: HistoryPt): String =
    if (h.whenMs > 0) java.text.SimpleDateFormat("d MMM", java.util.Locale.getDefault()).format(Date(h.whenMs)) else h.title

@Composable
private fun Kpi(label: String, value: String, modifier: Modifier) {
    Column(modifier.clip(RoundedCornerShape(16.dp)).background(SField).padding(horizontal = 10.dp, vertical = 9.dp)) {
        Text(label, fontSize = 11.sp, color = SMuted, fontWeight = FontWeight.SemiBold)
        Text(value, fontSize = 17.sp, fontWeight = FontWeight.ExtraBold, color = SInk)
    }
}

@Composable
private fun Block(title: String, content: @Composable ColumnScope.() -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(title, fontSize = 14.sp, fontWeight = FontWeight.Bold, color = SInk)
        content()
    }
}

/** Add or edit a student: name, the language parents read, and a picture. */
@Composable
fun StudentDialog(
    initial: StudentSummary?,
    usedAvatars: List<String?>,
    defaultLang: String,
    onSave: (first: String, last: String, lang: String, avatar: String, another: Boolean) -> Unit,
    onDismiss: () -> Unit
) {
    var first by remember { mutableStateOf(initial?.first ?: "") }
    var last by remember { mutableStateOf(initial?.last ?: "") }
    var lang by remember { mutableStateOf(initial?.parentLang ?: defaultLang) }
    var avatar by remember { mutableStateOf(initial?.let { avatarIdFor(it.id, it.avatar) } ?: nextAvatar(usedAvatars)) }
    var langOpen by remember { mutableStateOf(false) }

    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        val focus = androidx.compose.ui.platform.LocalFocusManager.current
        Surface(shape = RoundedCornerShape(28.dp), color = Color.White, modifier = Modifier.fillMaxWidth().systemBarsPadding().imePadding().padding(16.dp)) {
          Column {
            Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, top = 20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(if (initial == null) "Add student" else "Edit student", fontSize = 22.sp, fontWeight = FontWeight.ExtraBold, color = SInk, modifier = Modifier.weight(1f))
                    IconButton(onClick = onDismiss) { Icon(Icons.Rounded.Close, contentDescription = "Close", tint = SMuted) }
                    Button(
                        onClick = { onSave(first.trim(), last.trim(), lang, avatar, false) }, enabled = first.isNotBlank(), shape = SPill,
                        colors = ButtonDefaults.buttonColors(containerColor = SInk, contentColor = Color.White),
                        contentPadding = PaddingValues(horizontal = 20.dp, vertical = 8.dp)
                    ) { Text(if (initial == null) "Add" else "Save", fontWeight = FontWeight.Bold) }
                }
                val colors = TextFieldDefaults.colors(
                    focusedContainerColor = Color.White, unfocusedContainerColor = SField,
                    focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent, cursorColor = SInk
                )
                TextField(
                    first, { first = it }, singleLine = true, placeholder = { Text("First name") }, shape = RoundedCornerShape(14.dp), colors = colors,
                    keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(imeAction = androidx.compose.ui.text.input.ImeAction.Next),
                    modifier = Modifier.fillMaxWidth()
                )
                TextField(
                    last, { last = it }, singleLine = true, placeholder = { Text("Last name") }, shape = RoundedCornerShape(14.dp), colors = colors,
                    keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(imeAction = androidx.compose.ui.text.input.ImeAction.Done),
                    keyboardActions = androidx.compose.foundation.text.KeyboardActions(onDone = { focus.clearFocus() }),
                    modifier = Modifier.fillMaxWidth()
                )
                Box {
                    Row(
                        Modifier.fillMaxWidth().height(52.dp).clip(RoundedCornerShape(14.dp)).background(SField).clickable { langOpen = true }.padding(horizontal = 16.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("Parents read: $lang", fontSize = 15.sp, color = SInk, modifier = Modifier.weight(1f))
                        Icon(Icons.Rounded.ExpandMore, contentDescription = null, tint = SMuted)
                    }
                    DropdownMenu(expanded = langOpen, onDismissRequest = { langOpen = false }) {
                        LANGUAGE_CHOICES.forEach { l -> DropdownMenuItem(text = { Text(l) }, onClick = { lang = l; langOpen = false }) }
                    }
                }
                Text("Picture", fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, color = SMuted)
                AVATAR_IDS.chunked(5).forEach { rowIds ->
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        rowIds.forEach { a ->
                            Box(
                                Modifier.weight(1f).aspectRatio(1f).clip(RoundedCornerShape(18.dp))
                                    .border(if (avatar == a) 3.dp else 0.dp, if (avatar == a) SInk else Color.Transparent, RoundedCornerShape(18.dp))
                                    .clickable { avatar = a }
                            ) {
                                Image(painterResource(AVATAR_RES[a] ?: R.drawable.avatar_a01), contentDescription = "Picture $a", contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                            }
                        }
                        repeat(5 - rowIds.size) { Spacer(Modifier.weight(1f)) }
                    }
                }
                Spacer(Modifier.height(4.dp))
            }
          }
        }
    }
}

@Suppress("unused")
private val keepCircle = CircleShape

/** Class progress over time: average score of each grading round (same idea as the web Overview chart). */
@Composable
fun ClassTrendCard(points: List<Int>, modifier: Modifier = Modifier) {
    Surface(shape = RoundedCornerShape(24.dp), color = Color.White, modifier = modifier.fillMaxWidth()) {
        Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Class progress", fontWeight = FontWeight.Bold, fontSize = 17.sp, color = SInk, modifier = Modifier.weight(1f))
                Text("${points.last()}%", fontWeight = FontWeight.ExtraBold, fontSize = 17.sp, color = SInk)
            }
            androidx.compose.foundation.Canvas(Modifier.fillMaxWidth().height(90.dp)) {
                val n = points.size
                if (n < 2) return@Canvas
                val step = size.width / (n - 1)
                val path = androidx.compose.ui.graphics.Path()
                points.forEachIndexed { i, v ->
                    val x = i * step; val y = size.height * (1f - v.coerceIn(0, 100) / 100f)
                    if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
                }
                drawPath(path, Color(0xFF2F6F4F), style = androidx.compose.ui.graphics.drawscope.Stroke(width = 6f, cap = androidx.compose.ui.graphics.StrokeCap.Round))
                points.forEachIndexed { i, v -> drawCircle(Color(0xFF2F6F4F), 8f, androidx.compose.ui.geometry.Offset(i * step, size.height * (1f - v.coerceIn(0, 100) / 100f))) }
            }
            if (points.size < 2) Text("Grade more papers to see the trend.", fontSize = 12.5.sp, color = SMuted)
        }
    }
}
