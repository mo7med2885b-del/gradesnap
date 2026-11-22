import {
  getGenerativeModel,
  InferenceMode,
  Schema,
  type GenerateContentResult,
} from "firebase/ai";
import { getFirebaseServices } from "./firebase";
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
  const resp = result.response as unknown as { inferenceSource?: string };
  return resp.inferenceSource === "on_device" || resp.inferenceSource === "ON_DEVICE"
    ? "on-device"
    : "cloud";
}

async function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = String(reader.result || "");
      resolve(s.includes(",") ? s.split(",")[1] : s);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export async function checkChromeNanoStatus(): Promise<string> {
  const win = window as unknown as {
    LanguageModel?: { availability?: (opts?: unknown) => Promise<string> };
  };
  if (!win.LanguageModel?.availability) {
    return "Not detected in this browser (will use automatic Cloud Fallback)";
  }
  try {
    const status = await win.LanguageModel.availability({
      expectedInputs: [{ type: "image" }, { type: "text" }],
    });
    return `Chrome Prompt API (multimodal): ${status}`;
  } catch (err) {
    return `Chrome Prompt API check error: ${String(err)}`;
  }
}

export async function gradeWorksheetPhoto(
  file: File,
  mode: InferenceMode = InferenceMode.PREFER_ON_DEVICE,
  cloudModel = "gemini-2.5-flash"
): Promise<GradeResult> {
  const { ai } = getFirebaseServices();
  const compactKey = sampleData.assignment.questions.map((q) => ({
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
    model: cloudModel,
    mode,
    generationConfig: {
      temperature: 0,
      maxOutputTokens: 256,
      responseMimeType: "application/json",
      responseSchema: gradeSchema,
    },
  });

  const base64 = await fileToBase64(file);
  const start = performance.now();
  const result = await model.generateContent([
    prompt,
    { inlineData: { mimeType: file.type || "image/jpeg", data: base64 } },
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
    modelUsed: engine === "on-device" ? "Gemini Nano" : cloudModel,
    latencyMs,
    rawJson,
  };
}

export async function generateParentReportAndTranslate(
  studentFirstName: string,
  targetLanguage: string,
  score: number,
  maxScore: number,
  wrongAnswers: Array<{ id: string; skillCode: string; expected: string; got: string }>,
  cloudModel = "gemini-2.5-flash"
): Promise<{ report: ParentReportPayload; translatedText: string; latencyMs: number }> {
  const { ai } = getFirebaseServices();
  const start = performance.now();

  const reportModel = getGenerativeModel(ai, {
    model: cloudModel,
    mode: InferenceMode.ONLY_IN_CLOUD,
    generationConfig: {
      temperature: 0.3,
      responseMimeType: "application/json",
      responseSchema: parentReportSchema,
    },
  });

  const reportPrompt = [
    "You write a warm, clear, parent-friendly progress report for one student.",
    "Use ONLY the provided student data and curriculum skills. Keep under 120 words.",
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
      model: cloudModel,
      mode: InferenceMode.ONLY_IN_CLOUD,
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
  };
}
