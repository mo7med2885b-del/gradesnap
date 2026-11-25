package com.gradesnap.app

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Bundle
import android.util.Log
import android.view.WindowManager
import android.widget.TextView
import com.google.firebase.Firebase
import com.google.firebase.ai.InferenceMode
import com.google.firebase.ai.OnDeviceConfig
import com.google.firebase.ai.OnDeviceModelOption
import com.google.firebase.ai.ai
import com.google.firebase.ai.type.GenerativeBackend
import com.google.firebase.ai.type.PublicPreviewAPI
import com.google.firebase.ai.type.content
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import java.io.File

/**
 * Debug-only benchmark: every prompt in files/bench/prompts.json against every image in files/bench/,
 * on-device only. Results are appended to files/bench/results.jsonl.
 */
class BenchActivity : Activity() {
    private val scope = CoroutineScope(Dispatchers.Main)

    @OptIn(PublicPreviewAPI::class)
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val view = TextView(this).apply { textSize = 18f; setPadding(48, 160, 48, 48); text = "Prompt test starting…" }
        setContentView(view)
        val dir = File(filesDir, "bench")
        scope.launch {
            val spec = JSONObject(File(dir, "prompts.json").readText())
            val variants = spec.getJSONArray("variants")
            val images = dir.listFiles { f -> f.name.endsWith(".jpg") }!!.sortedBy { it.name }
            val out = File(dir, "results.jsonl").apply { writeText("") }
            var done = 0
            for (v in 0 until variants.length()) {
                val variant = variants.getJSONObject(v)
                val model = Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(
                    modelName = "gemini-3.5-flash-lite",
                    onDeviceConfig = OnDeviceConfig(
                        mode = InferenceMode.ONLY_ON_DEVICE,
                        modelOption = OnDeviceModelOption.PREVIEW_FAST,
                        maxOutputTokens = variant.optInt("maxTokens", 256),
                        temperature = variant.optDouble("temperature", 0.0).toFloat(),
                        topK = variant.optInt("topK", 1)
                    )
                )
                val textOnly = variant.optBoolean("text")
                for (img in if (textOnly) images.take(1) else images) {
                    view.text = "Testing ${variant.getString("name")}\n${img.name}\n${++done} / ${variants.length() * images.size}\n\nPlease leave the phone on this screen."
                    val bmp = withContext(Dispatchers.IO) { resize(BitmapFactory.decodeFile(img.path), variant.optInt("maxDim", 1024)) }
                    val line = JSONObject().put("variant", variant.getString("name")).put("image", img.name)
                    if (variant.optBoolean("app")) {
                        // The app's own grading path: prompt, parsing and scoring.
                        val grader = HybridGrader()
                        grader.checkOnDeviceStatus()
                        val roster = listOf("Amina Hassan", "Chloe Dubois", "Juma Ochieng", "Mateo Rivera", "Priya Nair", "Omar Farouk")
                        val full = withContext(Dispatchers.IO) { BitmapFactory.decodeFile(img.path) }
                        runCatching { grader.gradeBitmap(full, roster = roster) }
                            .onSuccess { r ->
                                line.put("ms", r.latencyMs).put("engine", r.engine).put("score", r.score).put("name", r.payload.studentName)
                                    .put("read", r.payload.answers.joinToString("|") { it.studentAnswer })
                            }
                            .onFailure { line.put("error", it.toString().take(300)) }
                        out.appendText(line.toString() + "\n")
                        Log.i("GSBench", "done ${img.name}")
                        delay(1_000)
                        continue
                    }
                    var attempt = 0
                    while (true) {
                        val start = System.currentTimeMillis()
                        try {
                            val res = withTimeout(90_000) {
                                model.generateContent(content { if (!textOnly) image(bmp); text(variant.getString("prompt")) })
                            }
                            line.put("ms", System.currentTimeMillis() - start).put("text", res.text.orEmpty())
                            break
                        } catch (e: Exception) {
                            // AICore reports BUSY or a quota when called back to back: wait and try again.
                            if (++attempt >= 4) { line.put("error", e.toString().take(300)); break }
                            Log.w("GSBench", "retry $attempt: ${e.message}")
                            delay(8_000L * attempt)
                        }
                    }
                    out.appendText(line.toString() + "\n")
                    Log.i("GSBench", "done ${variant.getString("name")} ${img.name} ${line.optLong("ms")}")
                    delay(1_000)
                }
            }
            view.text = "Prompt test finished."
            Log.i("GSBench", "FINISHED")
        }
    }

    private fun resize(src: Bitmap, maxDim: Int): Bitmap {
        val s = maxDim.toFloat() / maxOf(src.width, src.height)
        return if (s >= 1f) src else Bitmap.createScaledBitmap(src, (src.width * s).toInt(), (src.height * s).toInt(), true)
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }
}
