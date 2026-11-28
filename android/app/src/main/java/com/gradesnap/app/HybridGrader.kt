package com.gradesnap.app

import android.graphics.Bitmap
import android.util.Log
import com.google.firebase.Firebase
import com.google.firebase.ai.DownloadStatus
import com.google.firebase.ai.InferenceMode
import com.google.firebase.ai.InferenceSource
import com.google.firebase.ai.OnDeviceConfig
import com.google.firebase.ai.OnDeviceModelOption
import com.google.firebase.ai.OnDeviceModelStatus
import com.google.firebase.ai.ai
import com.google.firebase.ai.type.GenerativeBackend
import com.google.firebase.ai.type.PublicPreviewAPI
import com.google.firebase.ai.type.Schema
import com.google.firebase.ai.type.content
import com.google.firebase.ai.type.generationConfig
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
data class GradedAnswer(
    val id: String,
    val studentAnswer: String = "",
    val correct: Boolean = false,
    val confidence: String = "low",
    val type: String = "exact",
    val graded: Boolean = true,
    val judgement: String = "",
    val feedback: String = ""
)

@Serializable
data class GradePagePayload(
    val studentName: String = "",
    val answers: List<GradedAnswer> = emptyList()
)

data class GradeResult(
    val payload: GradePagePayload,
    val key: List<KeyItem>, // the key this page was marked with; later key edits must not change it
    val maxScore: Int,
    val engine: String, // "on-device" | "cloud"
    val latencyMs: Long,
    val rawJson: String,
    val escalation: String? = null
) {
    /** Points awarded with the teacher's marks: right = full points; an open "partial" keeps half unless it was right before. */
    fun scoreWith(marks: Map<String, Boolean>): Double {
        val points = key.associate { it.id to it.points.toDouble() }
        return payload.answers.filter { it.graded }.sumOf { a ->
            val full = points[a.id] ?: 0.0
            when {
                marks[a.id] ?: a.correct -> full
                !a.correct && a.judgement == "partial" && a.studentAnswer.isNotEmpty() -> full / 2
                else -> 0.0
            }
        }
    }

    val score: Double get() = scoreWith(emptyMap())
}

/** 3.0 -> "3", 3.5 -> "3.5" */
fun fmtScore(score: Double): String = if (score % 1.0 == 0.0) score.toInt().toString() else score.toString()

data class KeyItem(val id: String, val answer: String, val points: Int = 1, val skill: String = "GEN", val type: String = "exact", val prompt: String = "")

private const val ON_DEVICE_MAX_QUESTIONS = 20

@OptIn(PublicPreviewAPI::class)
class HybridGrader(
    private val cloudModelName: String = "gemini-3.5-flash-lite"
) {
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }

    // Default Quiz 1 key (mirrors shared/sample-class/sample-assignment.json)
    val defaultKey = listOf(
        KeyItem("1", "56", skill = "M5.MUL"), KeyItem("2", "42", skill = "M5.MUL"), KeyItem("3", "100", skill = "M5.MUL"),
        KeyItem("4", "8", skill = "M5.DIV"), KeyItem("5", "16", skill = "M5.DIV"), KeyItem("6", "3/4", skill = "M5.FRC"),
        KeyItem("7", "3/4", skill = "M5.FRC"), KeyItem("8", "1/2", skill = "M5.FRC"), KeyItem("9", "3.9", skill = "M5.DEC"),
        KeyItem("10", "3.5", skill = "M5.DEC")
    )

    private val responseSchema = Schema.obj(
        mapOf(
            "studentName" to Schema.string("Student name at top of page, or empty string if unreadable"),
            "answers" to Schema.array(
                Schema.obj(
                    mapOf(
                        "id" to Schema.string("Question id"),
                        "studentAnswer" to Schema.string("Student written answer as written"),
                        "confidence" to Schema.enumeration(listOf("high", "medium", "low"))
                    )
                )
            )
        )
    )

    /**
     * Which on-device Gemini Nano to ask AICore for. Gemini Nano 4 is still a preview on most phones
     * (it needs "AICore Developer Preview"), so we try PREVIEW_FAST first and fall back to STABLE.
     */
    var modelOption: OnDeviceModelOption = OnDeviceModelOption.PREVIEW_FAST
        private set

    private fun buildModel(mode: InferenceMode, option: OnDeviceModelOption = modelOption) = Firebase.ai(
        backend = GenerativeBackend.googleAI()
    ).generativeModel(
        modelName = cloudModelName,
        generationConfig = generationConfig {
            temperature = 0.0f
            maxOutputTokens = 512
            responseMimeType = "application/json"
            responseSchema = this@HybridGrader.responseSchema
        },
        // Short, deterministic output: about 3 s a page on a Galaxy S25 Ultra instead of 14 s.
        onDeviceConfig = OnDeviceConfig(mode = mode, modelOption = option, maxOutputTokens = 256, temperature = 0.0f, topK = 1)
    )

    private var hybridModel = buildModel(InferenceMode.PREFER_ON_DEVICE)
    private val cloudFallbackModel by lazy { buildModel(InferenceMode.ONLY_IN_CLOUD) }

    private suspend fun statusFor(option: OnDeviceModelOption): OnDeviceModelStatus? =
        runCatching { buildModel(InferenceMode.PREFER_ON_DEVICE, option).onDeviceExtension?.checkStatus() }
            .onFailure { Log.w("GradeSnapSpike", "status check failed for $option", it) }
            .getOrNull()

    /** Picks the best on-device model this phone can run right now (preview Nano 4 first, then stable). */
    suspend fun checkOnDeviceStatus(): String {
        val options = listOf(OnDeviceModelOption.PREVIEW_FAST, OnDeviceModelOption.STABLE)
        val statuses = options.associateWith { statusFor(it) }
        Log.i("GradeSnapSpike", "on-device status: $statuses")
        val chosen = options.firstOrNull { statuses[it] == OnDeviceModelStatus.AVAILABLE }
            ?: options.firstOrNull { statuses[it] == OnDeviceModelStatus.DOWNLOADING }
            ?: options.firstOrNull { statuses[it] == OnDeviceModelStatus.DOWNLOADABLE }
            ?: return "UNAVAILABLE (${statuses.values.joinToString()})"
        if (chosen != modelOption) {
            modelOption = chosen
            hybridModel = buildModel(InferenceMode.PREFER_ON_DEVICE)
        }
        val label = if (chosen == OnDeviceModelOption.STABLE) "stable" else "Nano 4 preview"
        return when (statuses[chosen]) {
            OnDeviceModelStatus.AVAILABLE -> "AVAILABLE ($label)"
            OnDeviceModelStatus.DOWNLOADING -> "DOWNLOADING ($label)"
            else -> "DOWNLOADABLE"
        }
    }

    fun downloadOnDeviceModel(): Flow<String> = flow {
        val ext = hybridModel.onDeviceExtension
        if (ext == null) {
            emit("On-device extension not present")
            return@flow
        }
        ext.download().collect { status ->
            when (status) {
                is DownloadStatus.DownloadStarted -> emit("Download started...")
                is DownloadStatus.DownloadInProgress -> emit("Downloading: ${status.totalBytesDownloaded / (1024 * 1024)} MB")
                is DownloadStatus.DownloadCompleted -> {
                    ext.warmUp()
                    emit("AVAILABLE (downloaded & warmed up)")
                }
                is DownloadStatus.DownloadFailed -> emit("Download failed: $status")
            }
        }
    }

    suspend fun gradeBitmap(
        bitmap: Bitmap,
        key: List<KeyItem> = defaultKey,
        forceCloud: Boolean = false,
        roster: List<String> = emptyList()
    ): GradeResult {
        // Nano reads the page freely (any number/kind of questions); right/wrong for keyed answers is checked in code.
        val promptText = """
            You are a careful teaching assistant looking at a photo of a student's handwritten worksheet.
            Look at the whole page and work out what is on it: the student's name, how many questions there are,
            and what kind each one is (number, fraction, decimal, word, multiple-choice letter, rating, sentence...).
            The teacher's answer key covers questions: ${key.joinToString(", ") { "${it.id} (${describeType(it.type)})" }}. The page may have more or fewer.
            For EVERY question you can see, copy the student's answer exactly as written. Do not correct it and do not grade it.
            Give only the student's final answer, never the question itself, and ignore crossed-out writing.
            If an answer is blank or you can't read it, use "" with confidence "low".
            ${if (key.any { it.type == "open" }) "For open-answer questions also add \"judgement\": \"correct\", \"partial\" or \"incorrect\" and a one-sentence \"feedback\", comparing the student's answer with the model answer: " + key.filter { it.type == "open" }.joinToString("; ") { "Q${it.id}: ${it.answer}" } else ""}
            Reply with JSON only, in this shape:
            {"studentName": "...", "questionCount": 10, "answers": [{"id": "1", "studentAnswer": "...", "confidence": "high|medium|low"}]}
        """.trimIndent()

        // Downscale large camera photos to keep prompt tokens well under the 4,000-token on-device limit
        val resized = resizeForNano(bitmap, maxDim = 1024)
        val input = content {
            image(resized)
            text(promptText)
        }

        // The on-device model gets its own short prompt; the cloud keeps the detailed one.
        val localInput = content {
            image(resized)
            text(onDevicePrompt(key, roster))
        }

        val start = System.currentTimeMillis()
        val hasOpen = key.any { it.type == "open" }
        val toCloud = forceCloud || hasOpen || key.size > ON_DEVICE_MAX_QUESTIONS
        var response = if (toCloud) generateCloud(input) else runWithBusyRetry(localInput, input)
        var escalation: String? = null

        var read = parseReadTolerant(response.text ?: "{}")
        // Nano is fast and free but sometimes misses an answer. Two or more unclear answers: read the page again in the cloud.
        if (!toCloud && response.inferenceSource == InferenceSource.ON_DEVICE) {
            val byId = read.answers.associateBy { it.id.trim() }
            val unclear = key.count { k -> byId[k.id]?.studentAnswer.isNullOrBlank() || byId[k.id]?.confidence == "low" }
            if (unclear >= 2) {
                runCatching { generateCloud(input) }.onSuccess { cloud ->
                    response = cloud
                    read = parseReadTolerant(cloud.text ?: "{}")
                    escalation = "$unclear unclear answers, re-read in cloud"
                }
            }
        }
        val latencyMs = System.currentTimeMillis() - start
        val raw = response.text ?: "{}"

        // Deterministic grading in code: compare what was read with the answer key.
        val readById = read.answers.associateBy { it.id.trim() }
        val payload = GradePagePayload(
            studentName = read.studentName,
            answers = key.map { k ->
                val a = readById[k.id]
                val raw = a?.studentAnswer?.trim().orEmpty()
                val written = if (k.type == "exact" || k.type == "choice") finalAnswer(raw) else raw
                val conf = if (written.isEmpty()) "low" else (a?.confidence ?: "medium")
                when (k.type) {
                    "rating" -> GradedAnswer(k.id, written, false, conf, type = "rating", graded = false)
                    "open" -> {
                        val j = a?.judgement?.lowercase().orEmpty().ifBlank { "incorrect" }
                        GradedAnswer(k.id, written, j == "correct" && written.isNotEmpty(), conf, type = "open", judgement = j, feedback = a?.feedback.orEmpty())
                    }
                    else -> {
                        val ok = if (k.type == "choice") written.isNotEmpty() && normalizeChoice(written) == normalizeChoice(k.answer) else isAnswerCorrect(written, k.answer)
                        GradedAnswer(k.id, written, ok, conf, type = k.type)
                    }
                }
            }
        )
        val maxScore = key.filter { it.type != "rating" }.sumOf { it.points }

        val engine = if (response.inferenceSource == InferenceSource.ON_DEVICE) "on-device" else "cloud"
        val result = GradeResult(payload, key, maxScore, engine, latencyMs, raw, escalation)
        Log.i("GradeSnapSpike", "engine=$engine latency=${latencyMs}ms score=${result.score}/$maxScore esc=$escalation")
        return result
    }

    /** Cloud call that retries when the model is briefly overloaded (429 / 5xx). */
    private suspend fun generateCloud(input: com.google.firebase.ai.type.Content): com.google.firebase.ai.type.GenerateContentResponse {
        var last: Exception? = null
        repeat(4) { i ->
            try {
                return cloudFallbackModel.generateContent(input)
            } catch (e: Exception) {
                last = e
                val m = e.message.orEmpty()
                val transient = Regex("\\b(429|500|502|503|504)\\b|high demand|overloaded|unavailable", RegexOption.IGNORE_CASE).containsMatchIn(m)
                if (!transient || i == 3) throw e
                delay(1200L * (i + 1))
            }
        }
        throw last ?: IllegalStateException("cloud call failed")
    }

    private suspend fun runWithBusyRetry(
        local: com.google.firebase.ai.type.Content,
        cloud: com.google.firebase.ai.type.Content
    ) =
        try {
            hybridModel.generateContent(local)
        } catch (e: Exception) {
            if (e.message?.contains("BUSY", ignoreCase = true) == true) {
                delay(600)
                try {
                    hybridModel.generateContent(local)
                } catch (_: Exception) {
                    generateCloud(cloud)
                }
            } else {
                generateCloud(cloud)
            }
        }

    /**
     * Tested on 9 sample pages: 88/90 answers and 9/9 names read correctly.
     * The class list stops near-miss names; the model only transcribes, scoring stays in code.
     */
    private fun onDevicePrompt(key: List<KeyItem>, roster: List<String>): String {
        val ids = key.joinToString(", ") { it.id }
        val shape = "{\"name\":\"\",\"a\":{" + key.joinToString(",") { "\"${it.id}\":\"\"" } + "},\"u\":[]}"
        val hints = key.filter { it.type == "choice" || it.type == "rating" }.joinToString("; ") {
            "question ${it.id}: " + if (it.type == "choice") "answer with the letter" else "answer with the number or option chosen"
        }
        return listOfNotNull(
            "Role: exam transcriber. Copy what the child wrote; never solve, never correct.",
            if (roster.isEmpty()) "name: the student's name written on the page, or \"\"."
            else "name: the student is one of: ${roster.joinToString(", ")}. Reply with the closest one; if the page shows no name, \"\".",
            "a: for questions $ids, the child's final answer only (after \"=\" or in the answer box). Unreadable or blank: \"\".",
            hints.ifBlank { null },
            "Children often scratch out a first try and rewrite beside or underneath. A number with lines through it is NOT the answer; the clean number next to it or below it is.",
            "u: question numbers you could not read clearly, otherwise [].",
            "Reply with one line of minified JSON, no code fence: $shape"
        ).joinToString("\n")
    }

    /**
     * Accepts the different JSON shapes models return: name/studentName, answers/questions/items,
     * id/questionId/question/number (string or number, "Q3" -> "3"), studentAnswer/answer/response/value.
     */
    private fun parseReadTolerant(raw: String): GradePagePayload {
        val root = runCatching { json.parseToJsonElement(extractJsonObject(raw)) as? kotlinx.serialization.json.JsonObject }
            .getOrNull() ?: return GradePagePayload()
        fun kotlinx.serialization.json.JsonObject.str(vararg keys: String): String? =
            keys.firstNotNullOfOrNull { k ->
                (this[k] as? kotlinx.serialization.json.JsonPrimitive)?.let { p -> if (p.isString) p.content else p.toString() }
            }
        val name = root.str("studentName", "name", "student").orEmpty()
        (root["a"] as? kotlinx.serialization.json.JsonObject)?.let { compact ->
            val unsure = (root["u"] as? kotlinx.serialization.json.JsonArray)
                ?.mapNotNull { (it as? kotlinx.serialization.json.JsonPrimitive)?.content?.removePrefix("Q") }?.toSet().orEmpty()
            val read = compact.map { (id, v) ->
                GradedAnswer(
                    id = id.trim().removePrefix("Q"),
                    studentAnswer = (v as? kotlinx.serialization.json.JsonPrimitive)?.content.orEmpty(),
                    confidence = if (id in unsure) "low" else "high"
                )
            }
            return GradePagePayload(studentName = name, answers = read)
        }
        val list = listOf("answers", "questions", "items", "responses")
            .firstNotNullOfOrNull { root[it] as? kotlinx.serialization.json.JsonArray }
            ?: return GradePagePayload(studentName = name)
        val answers = list.mapIndexedNotNull { i, el ->
            val o = el as? kotlinx.serialization.json.JsonObject ?: return@mapIndexedNotNull null
            val id = (o.str("id", "questionId", "question_id", "question", "number", "q") ?: "${i + 1}")
                .trim().removePrefix("Q").removePrefix("q").trim()
            GradedAnswer(
                id = id,
                studentAnswer = o.str("studentAnswer", "student_answer", "answer", "response", "value").orEmpty(),
                confidence = o.str("confidence")?.lowercase()?.takeIf { it in setOf("high", "medium", "low") } ?: "medium",
                judgement = o.str("judgement", "judgment")?.lowercase().orEmpty(),
                feedback = o.str("feedback").orEmpty()
            )
        }
        return GradePagePayload(studentName = name, answers = answers)
    }

    /** Returns the outermost {...} in the text, dropping markdown fences or stray words around it. */
    private fun extractJsonObject(text: String): String {
        val start = text.indexOf('{')
        val end = text.lastIndexOf('}')
        return if (start >= 0 && end > start) text.substring(start, end + 1) else text
    }

    /** Models sometimes copy the whole line ("7×8=54") or a crossed-out try above the answer. Keep the final answer only. */
    private fun finalAnswer(s: String): String =
        s.lines().lastOrNull { it.isNotBlank() }.orEmpty().substringAfterLast('=').trim()

    private fun normalizeChoice(s: String) = s.replace(Regex("[\\s().:]"), "").uppercase()

    private fun describeType(t: String) = when (t) {
        "choice" -> "multiple choice, copy the letter"
        "rating" -> "rating scale, copy the number or option chosen"
        "open" -> "open answer, copy the full written answer"
        else -> "short answer"
    }

    private fun normalizeAnswer(s: String) =
        s.lowercase().replace(Regex("\\s+"), "").replace(',', '.')

    /** Exact match after normalizing; numeric keys also accept equal numbers ("3.50" = "3.5").
     *  Fraction keys need the same written fraction, since simplifying is part of the skill. */
    fun isAnswerCorrect(studentAnswer: String, key: String): Boolean {
        val a = normalizeAnswer(studentAnswer)
        val k = normalizeAnswer(key)
        if (a.isEmpty()) return false
        if (a == k) return true
        val num = Regex("^-?\\d+(\\.\\d+)?$")
        if (num.matches(a) && num.matches(k)) return kotlin.math.abs(a.toDouble() - k.toDouble()) < 1e-9
        return false
    }

    private fun resizeForNano(src: Bitmap, maxDim: Int): Bitmap {
        val w = src.width
        val h = src.height
        if (w <= maxDim && h <= maxDim) return src
        val scale = maxDim.toFloat() / maxOf(w, h).toFloat()
        return Bitmap.createScaledBitmap(src, (w * scale).toInt(), (h * scale).toInt(), true)
    }
}
