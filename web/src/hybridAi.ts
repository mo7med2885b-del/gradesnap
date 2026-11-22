import {
  getGenerativeModel,
  InferenceMode,
  InferenceSource,
  ResponseModality,
  Schema,
  type GenerateContentResult,
  type InlineDataPart,
} from "firebase/ai";
import { getCachedRuntimeConfig, getFirebaseServices } from "./firebase";
import sampleData from "../../shared/sample-class/sample-assignment.json";

export interface GradedAnswer {
  id: string;
  studentAnswer: string;
  correct: boolean;
  confidence: "high" | "medium" | "low";
}

export interface GradePagePayload {
  studentName: string;
  answers: GradedAnswer[];
}

export interface GradeResult {
  payload: GradePagePayload;
  score: number;
  maxScore: number;
  engine: "on-device" | "cloud";
  modelUsed: string;
  latencyMs: number;
  rawJson: string;
}

export interface AnswerKeyQuestion {
  id: string;
  prompt: string;
  correctAnswer: string;
  points: number;
  skillCode: string;
}

export interface EssayGradeResult {
  studentName: string;
  detectedTopic: string;
  score: number;
  maxScore: number;
  summary: string;
  strengths: string[];
  improvements: string[];
  grammarFixes: Array<{ original: string; suggestion: string }>;
  engine: "cloud";
  modelUsed: string;
  latencyMs: number;
}

export interface ParentReportPayload {
  summary: string;
  strengths: string[];
  toPractice: Array<{ skill: string; tip: string }>;
  progressNote: string;
}

const gradeSchema = Schema.object({
  properties: {
    studentName: Schema.string({
      description: "Student name written at top of worksheet, or empty string if unreadable",
    }),
    answers: Schema.array({
      items: Schema.object({
        properties: {
          id: Schema.string(),
          studentAnswer: Schema.string(),
          correct: Schema.boolean(),
          confidence: Schema.enumString({ enum: ["high", "medium", "low"] }),
        },
      }),
    }),
  },
});

const parentReportSchema = Schema.object({
  properties: {
    summary: Schema.string(),
    strengths: Schema.array({ items: Schema.string() }),
    toPractice: Schema.array({
      items: Schema.object({
        properties: {
          skill: Schema.string(),
          tip: Schema.string(),
        },
      }),
    }),
    progressNote: Schema.string(),
  },
});

function detectInferenceSource(result: GenerateContentResult): "on-device" | "cloud" {
  return result.response.inferenceSource === InferenceSource.ON_DEVICE
    ? "on-device"
    : "cloud";
}

async function resizeImageToBase64(file: File, maxDim = 1024): Promise<{ data: string; mimeType: string }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable");
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
  return { data: dataUrl.split(",")[1], mimeType: "image/jpeg" };
}

export async function checkChromeNanoStatus(): Promise<{ state: string; label: string }> {
  const win = window as unknown as {
    LanguageModel?: { availability?: (opts?: unknown) => Promise<string> };
  };
  if (!win.LanguageModel?.availability) {
    return { state: "unavailable", label: "Chrome Nano unavailable (Cloud Fallback)" };
  }
  try {
    const status = await win.LanguageModel.availability({
      expectedInputs: [{ type: "image" }, { type: "text" }],
    });
    return { state: status, label: `Chrome Nano (multimodal): ${status}` };
  } catch (err) {
    return { state: "error", label: `Chrome Nano check error: ${String(err)}` };
  }
}

export async function downloadChromeNano(onProgress?: (pct: number) => void): Promise<string> {
  const win = window as unknown as {
    LanguageModel?: {
      create?: (opts?: {
        expectedInputs?: Array<{ type: string }>;
        monitor?: (m: EventTarget) => void;
      }) => Promise<{ destroy?: () => void }>;
    };
  };
  if (!win.LanguageModel?.create) {
    throw new Error("Chrome Prompt API is not available in this browser.");
  }
  const session = await win.LanguageModel.create({
    expectedInputs: [{ type: "image" }, { type: "text" }],
    monitor(m) {
      m.addEventListener("downloadprogress", (e: Event) => {
        const loaded = (e as unknown as { loaded?: number }).loaded ?? 0;
        onProgress?.(Math.round(loaded * 100));
      });
    },
  });
  session.destroy?.();
  return "Chrome Nano (multimodal): available";
}

import gradeJsonSchema from "../../shared/schemas/grade-page.schema.json";

export async function gradeWorksheetPhoto(
  file: File,
  mode: InferenceMode = InferenceMode.PREFER_ON_DEVICE,
  customKey?: AnswerKeyQuestion[],
  cloudModel?: string
): Promise<GradeResult> {
  const { ai } = getFirebaseServices();
  const activeCloudModel = cloudModel || getCachedRuntimeConfig().cloudModel;
  const activeQuestions = customKey && customKey.length > 0 ? customKey : sampleData.assignment.questions;
  const compactKey = activeQuestions.map((q) => ({
    id: q.id,
    answer: q.correctAnswer,
    points: q.points,
  }));

  const prompt = [
    "You grade a student's worksheet photo. Use ONLY the answer key.",
    "For each question id, read the student's written answer exactly as written.",
    "Mark correct if it matches the key (ignore case/spacing; numbers must be equal).",
    'If unreadable, set studentAnswer="" and confidence="low".',
    "Return ONLY valid JSON matching the schema. Do not include explanations.",
    `Answer key: ${JSON.stringify(compactKey)}`,
  ].join("\n");

  const model = getGenerativeModel(ai, {
    mode,
    inCloudParams: {
      model: activeCloudModel,
      generationConfig: {
        temperature: 0,
        maxOutputTokens: 1024,
        responseMimeType: "application/json",
        responseSchema: gradeSchema,
      },
    },
    onDeviceParams: {
      createOptions: {
        expectedInputs: [{ type: "image" }, { type: "text" }],
      },
      promptOptions: {
        responseConstraint: gradeJsonSchema as Record<string, unknown>,
      },
    },
  });

  const resized = await resizeImageToBase64(file, 1024);
  const start = performance.now();
  const result = await model.generateContent([
    prompt,
    { type: "inlineData", inlineData: { mimeType: resized.mimeType, data: resized.data } },
  ]);
  const latencyMs = Math.round(performance.now() - start);
  const rawJson = result.response.text();
  const payload = JSON.parse(rawJson) as GradePagePayload;

  // Deterministic score calculation in code (never trust model arithmetic)
  const pointsById = new Map(compactKey.map((k) => [k.id, k.points]));
  const maxScore = compactKey.reduce((sum, k) => sum + k.points, 0);
  const score = (payload.answers || []).reduce(
    (sum, a) => sum + (a.correct ? pointsById.get(a.id) ?? 0 : 0),
    0
  );

  const engine = detectInferenceSource(result);
  return {
    payload,
    score,
    maxScore,
    engine,
    modelUsed: engine === "on-device" ? "Gemini Nano" : activeCloudModel,
    latencyMs,
    rawJson,
  };
}

const essayGradeSchema = Schema.object({
  properties: {
    studentName: Schema.string(),
    detectedTopic: Schema.string(),
    score: Schema.integer(),
    summary: Schema.string(),
    strengths: Schema.array({ items: Schema.string() }),
    improvements: Schema.array({ items: Schema.string() }),
    grammarFixes: Schema.array({
      items: Schema.object({
        properties: {
          original: Schema.string(),
          suggestion: Schema.string(),
        },
      }),
    }),
  },
});

export async function gradeEssayOrOpenEndedPhoto(
  file: File,
  rubricHint: string,
  cloudModel?: string
): Promise<EssayGradeResult> {
  const { ai } = getFirebaseServices();
  const activeCloudModel = cloudModel || getCachedRuntimeConfig().cloudModel;

  const model = getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: {
      model: activeCloudModel,
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 1024,
        responseMimeType: "application/json",
        responseSchema: essayGradeSchema,
      },
    },
  });

  const prompt = [
    "You are a supportive K-12 teacher grading an open-ended student worksheet, paragraph, or essay photo.",
    "Read the student's actual writing from the image carefully. Do NOT invent content that is not in the photo.",
    rubricHint.trim()
      ? `Teacher rubric / topic focus: ${rubricHint.trim()}`
      : "Auto-detect the topic and grade fairly out of 10 on clarity, accuracy, and language.",
    "Return score as an integer from 0 to 10, a 2-sentence summary, 2 strengths, 2 concrete improvements, and up to 3 grammar/spelling fixes.",
  ].join("\n");

  const resized = await resizeImageToBase64(file, 1024);
  const start = performance.now();
  const result = await model.generateContent([
    prompt,
    { type: "inlineData", inlineData: { mimeType: resized.mimeType, data: resized.data } },
  ]);
  const latencyMs = Math.round(performance.now() - start);
  const parsed = JSON.parse(result.response.text()) as Omit<
    EssayGradeResult,
    "maxScore" | "engine" | "modelUsed" | "latencyMs"
  >;

  return {
    ...parsed,
    score: Math.max(0, Math.min(10, Math.round(parsed.score || 0))),
    maxScore: 10,
    engine: "cloud",
    modelUsed: activeCloudModel,
    latencyMs,
  };
}

export async function generateParentReportAndTranslate(
  studentFirstName: string,
  targetLanguage: string,
  score: number,
  maxScore: number,
  wrongAnswers: Array<{ id: string; skillCode: string; expected: string; got: string }>,
  cloudModel?: string
): Promise<{ report: ParentReportPayload; translatedText: string; latencyMs: number; modelUsed: string }> {
  const { ai } = getFirebaseServices();
  const activeCloudModel = cloudModel || getCachedRuntimeConfig().cloudModel;
  const maxWords = getCachedRuntimeConfig().reportMaxWords;
  const start = performance.now();

  const reportModel = getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: {
      model: activeCloudModel,
      generationConfig: {
        temperature: 0.3,
        responseMimeType: "application/json",
        responseSchema: parentReportSchema,
      },
    },
  });

  const reportPrompt = [
    "You write a warm, clear, parent-friendly progress report for one student.",
    `Use ONLY the provided student data and curriculum skills. Keep under ${maxWords} words.`,
    `Student: ${studentFirstName}, Score: ${score}/${maxScore}`,
    `Skills: ${JSON.stringify(sampleData.assignment.skills)}`,
    `Mistakes: ${JSON.stringify(wrongAnswers)}`,
  ].join("\n");

  const reportRes = await reportModel.generateContent(reportPrompt);
  const report = JSON.parse(reportRes.response.text()) as ParentReportPayload;

  const plainEnglish = [
    report.summary,
    report.strengths.length ? `Strengths: ${report.strengths.join("; ")}.` : "",
    report.toPractice.length
      ? `Practice at home: ${report.toPractice.map((p) => `${p.skill} — ${p.tip}`).join(" ")}`
      : "",
    report.progressNote,
  ]
    .filter(Boolean)
    .join(" ");

  let translatedText = plainEnglish;
  if (targetLanguage.toLowerCase() !== "english") {
    const translateModel = getGenerativeModel(ai, {
      mode: InferenceMode.ONLY_IN_CLOUD,
      inCloudParams: { model: activeCloudModel },
    });
    const tr = await translateModel.generateContent(
      `Translate this short parent school report into natural, warm, everyday ${targetLanguage}. Output ONLY the translation:\n\n${plainEnglish}`
    );
    translatedText = tr.response.text().trim();
  }

  return {
    report,
    translatedText,
    latencyMs: Math.round(performance.now() - start),
    modelUsed: activeCloudModel,
  };
}

function pcm16ToWavBase64(pcmBase64: string, sampleRate = 24000, channels = 1): string {
  const bin = atob(pcmBase64);
  const pcmLen = bin.length;
  const buf = new ArrayBuffer(44 + pcmLen);
  const view = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + pcmLen, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, pcmLen, true);
  const out = new Uint8Array(buf, 44);
  for (let i = 0; i < pcmLen; i++) out[i] = bin.charCodeAt(i);
  let raw = "";
  const all = new Uint8Array(buf);
  for (let i = 0; i < all.length; i++) raw += String.fromCharCode(all[i]);
  return btoa(raw);
}

export async function synthesizeVoiceNote(
  text: string,
  language: string,
  ttsModel?: string
): Promise<{ audioDataUrl: string; byteLength: number; latencyMs: number; modelUsed: string }> {
  const { ai } = getFirebaseServices();
  const activeTtsModel = ttsModel || getCachedRuntimeConfig().ttsModel;
  const start = performance.now();

  const model = getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: {
      model: activeTtsModel,
      generationConfig: {
        responseModalities: [ResponseModality.AUDIO],
      },
    },
  });

  const res = await model.generateContent(
    `Read this short parent school report aloud warmly and clearly in ${language}:\n\n${text}`
  );
  const parts = res.response.candidates?.[0]?.content?.parts ?? [];
  const audioPart = parts.find(
    (p): p is InlineDataPart => "inlineData" in p && Boolean(p.inlineData?.data)
  );
  if (!audioPart) {
    throw new Error(`No audio returned by ${activeTtsModel}`);
  }

  const mime = audioPart.inlineData.mimeType || "audio/L16;rate=24000";
  const isRawPcm = mime.toLowerCase().includes("l16") || mime.toLowerCase().includes("pcm");
  const finalBase64 = isRawPcm ? pcm16ToWavBase64(audioPart.inlineData.data) : audioPart.inlineData.data;
  const finalMime = isRawPcm ? "audio/wav" : mime;

  return {
    audioDataUrl: `data:${finalMime};base64,${finalBase64}`,
    byteLength: Math.floor((finalBase64.length * 3) / 4),
    latencyMs: Math.round(performance.now() - start),
    modelUsed: activeTtsModel,
  };
}
