package com.gradesnap.app

import android.graphics.Bitmap
import android.util.Log
import com.google.firebase.Firebase
import com.google.firebase.ai.DownloadStatus
import com.google.firebase.ai.InferenceMode
import com.google.firebase.ai.InferenceSource
import com.google.firebase.ai.OnDeviceConfig
import com.google.firebase.ai.ai
import com.google.firebase.ai.ondevice.OnDeviceModelStatus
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
    val confidence: String = "low"
)

@Serializable
data class GradePagePayload(
    val studentName: String = "",
    val answers: List<GradedAnswer> = emptyList()
)

data class GradeResult(
    val payload: GradePagePayload,
    val score: Int,
    val maxScore: Int,
    val engine: String, // "on-device" | "cloud"
    val latencyMs: Long,
    val rawJson: String
)

data class KeyItem(val id: String, val answer: String, val points: Int = 1)

@OptIn(PublicPreviewAPI::class)
class HybridGrader(
    private val cloudModelName: String = "gemini-3.5-flash-lite"
) {
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }

    // Default Quiz 1 key (mirrors shared/sample-class/sample-assignment.json)
    val defaultKey = listOf(
        KeyItem("1", "56"), KeyItem("2", "42"), KeyItem("3", "100"),
        KeyItem("4", "8"), KeyItem("5", "16"), KeyItem("6", "3/4"),
        KeyItem("7", "3/4"), KeyItem("8", "1/2"), KeyItem("9", "3.9"),
        KeyItem("10", "3.5")
    )

    private val responseSchema = Schema.obj(
        mapOf(
            "studentName" to Schema.string("Student name at top of page, or empty string if unreadable"),
            "answers" to Schema.array(
                Schema.obj(
                    mapOf(
                        "id" to Schema.string("Question id"),
                        "studentAnswer" to Schema.string("Student written answer as written"),
                        "correct" to Schema.boolean("True if answer matches key"),
                        "confidence" to Schema.enumeration(listOf("high", "medium", "low"))
                    )
                )
            )
        )
    )

    private fun buildModel(mode: InferenceMode) = Firebase.ai(
        backend = GenerativeBackend.googleAI()
    ).generativeModel(
        modelName = cloudModelName,
        generationConfig = generationConfig {
            temperature = 0.0f
            maxOutputTokens = 512
            responseMimeType = "application/json"
            responseSchema = this@HybridGrader.responseSchema
        },
        onDeviceConfig = OnDeviceConfig(mode = mode)
    )

    private val hybridModel by lazy { buildModel(InferenceMode.PREFER_ON_DEVICE) }
    private val cloudFallbackModel by lazy { buildModel(InferenceMode.ONLY_IN_CLOUD) }

    suspend fun checkOnDeviceStatus(): String {
        val ext = hybridModel.onDeviceExtension ?: return "NO_EXTENSION"
        return when (val st = ext.checkStatus()) {
            OnDeviceModelStatus.AVAILABLE -> "AVAILABLE"
            OnDeviceModelStatus.DOWNLOADABLE -> "DOWNLOADABLE"
            OnDeviceModelStatus.DOWNLOADING -> "DOWNLOADING"
            else -> "UNAVAILABLE ($st)"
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
        forceCloud: Boolean = false
    ): GradeResult {
        val compactKey = key.joinToString(",", "[", "]") {
            """{"id":"${it.id}","answer":"${it.answer}","points":${it.points}}"""
        }
        val promptText = """
            You grade a student's worksheet photo. Use ONLY the answer key.
            For each question id, read the student's written answer exactly as written.
            Mark correct if it matches the key (ignore case/spacing; numbers must be equal).
            If unreadable, set studentAnswer="" and confidence="low".
            Return ONLY valid JSON matching the schema. Do not include explanations.
            Answer key: $compactKey
        """.trimIndent()

        // Downscale large camera photos to keep prompt tokens well under the 4,000-token on-device limit
        val resized = resizeForNano(bitmap, maxDim = 1024)
        val input = content {
            image(resized)
            text(promptText)
        }

        val start = System.currentTimeMillis()
        val response = if (forceCloud) {
            cloudFallbackModel.generateContent(input)
        } else {
            runWithBusyRetry(input)
        }
        val latencyMs = System.currentTimeMillis() - start

        val raw = response.text ?: "{}"
        val payload = runCatching { json.decodeFromString<GradePagePayload>(raw) }
            .getOrElse { GradePagePayload() }

        // Compute score deterministically in code (never trust model arithmetic)
        val pointsById = key.associate { it.id to it.points }
        val maxScore = key.sumOf { it.points }
        val score = payload.answers.sumOf { ans ->
            if (ans.correct) pointsById[ans.id] ?: 0 else 0
        }

        val engine = if (response.inferenceSource == InferenceSource.ON_DEVICE) "on-device" else "cloud"
        Log.i("GradeSnapSpike", "engine=$engine latency=${latencyMs}ms score=$score/$maxScore raw=$raw")
        return GradeResult(payload, score, maxScore, engine, latencyMs, raw)
    }

    private suspend fun runWithBusyRetry(input: com.google.firebase.ai.type.Content) =
        try {
            hybridModel.generateContent(input)
        } catch (e: Exception) {
            if (e.message?.contains("BUSY", ignoreCase = true) == true) {
                delay(600)
                try {
                    hybridModel.generateContent(input)
                } catch (_: Exception) {
                    cloudFallbackModel.generateContent(input)
                }
            } else {
                cloudFallbackModel.generateContent(input)
            }
        }

    private fun resizeForNano(src: Bitmap, maxDim: Int): Bitmap {
        val w = src.width
        val h = src.height
        if (w <= maxDim && h <= maxDim) return src
        val scale = maxDim.toFloat() / maxOf(w, h).toFloat()
        return Bitmap.createScaledBitmap(src, (w * scale).toInt(), (h * scale).toInt(), true)
    }
}
