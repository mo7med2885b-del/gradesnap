import {
  getGenerativeModel,
  InferenceMode,
  InferenceSource,
  ResponseModality,
  Schema,
  type GenerateContentResult,
  type InlineDataPart,
} from "firebase/ai";
import { getCachedRuntimeConfig, getFirebaseServices, useBackupCloudModel } from "./firebase";
import sampleData from "../../shared/sample-class/sample-assignment.json";
import { normalizeKey } from "./lib/keyShape";

/** exact = number/word/fraction · choice = multiple choice letter · rating = scale, not graded · open = free text, judged in cloud */
export type QuestionType = "exact" | "choice" | "rating" | "open";

export interface GradedAnswer {
  id: string;
  studentAnswer: string;
  correct: boolean;
  confidence: "high" | "medium" | "low";
  type?: QuestionType;
  /** false for ungraded items such as ratings */
  graded?: boolean;
  awardedPoints?: number;
  feedback?: string;
  /** The teacher flipped this mark; original keeps the AI's mark so flipping back restores it. */
  changed?: boolean;
  original?: { correct: boolean; awardedPoints: number };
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
  /** Why this page went to the cloud instead of (or after) Nano, if it did. */
  escalation?: string;
  /** Extra items the cloud found on the page that are not in the answer key. */
  extraItems?: Array<{ label: string; studentAnswer: string }>;
}

export interface AnswerKeyQuestion {
  id: string;
  prompt: string;
  /** For open questions: the model answer or rubric the cloud judges against. */
  correctAnswer: string;
  points: number;
  skillCode: string;
  type?: QuestionType;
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

export interface ClassSummaryPayload {
  commonMistakes: Array<{ questionId: string; pattern: string; count: number }>;
  reteachSkills: string[];
  studentsNeedingHelp: string[];
}

export interface ParentReportPayload {
  summary: string;
  strengths: string[];
  toPractice: Array<{ skill: string; tip: string }>;
  progressNote: string;
}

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


function normalizeAnswer(s: string): string {
  return s.toLowerCase().replace(/\s+/g, "").replace(/,/g, ".");
}

function toNumber(s: string): number | null {
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return null;
}

/** Exact match after normalizing; numeric keys also accept equal numbers (e.g. "3.50" = "3.5").
 *  Fraction keys need the same written fraction, since simplifying is part of the skill. */
export function isAnswerCorrect(studentAnswer: string, key: string): boolean {
  const a = normalizeAnswer(studentAnswer);
  const k = normalizeAnswer(key);
  if (!a) return false;
  if (a === k) return true;
  const an = toNumber(a);
  const kn = toNumber(k);
  return an !== null && kn !== null && Math.abs(an - kn) < 1e-9;
}

const isTransient = (e: unknown) => /\[(429|500|502|503|504)\s*\]|high demand|overloaded|unavailable/i.test(e instanceof Error ? e.message : String(e));

/** Retries a cloud call a few times when the model is briefly overloaded (429 / 5xx). */
export async function withRetry<T>(fn: () => Promise<T>, tries = 4): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      // A call that hangs is cut after 40 s and retried, so the screen never spins forever.
      return await Promise.race([
        fn(),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("Request timed out (unavailable)")), 40_000)),
      ]);
    } catch (e) {
      last = e;
      if (!isTransient(e) || i === tries - 1) throw e;
      // Overloaded: switch to the backup model for the next attempts (and the next few minutes).
      useBackupCloudModel("gemini-3.8-flash");
      await new Promise((r) => setTimeout(r, 1200 * (i + 1) + Math.random() * 600));
    }
  }
  throw last;
}

/** Keeps only the outermost {...}; on-device models sometimes wrap JSON in ```json fences. */
function extractJsonObject(text: string): string {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  return start >= 0 && end > start ? text.slice(start, end + 1) : text;
}

/** Models sometimes copy the whole line ("7×8=54") or a crossed-out try above the answer. Keep the final answer only. */
export function finalAnswer(s: string): string {
  const line = s.split(/\r?\n/).filter((l) => l.trim()).pop() ?? "";
  return line.slice(line.lastIndexOf("=") + 1).trim();
}

function normalizeChoice(s: string): string {
  // "(b)", "B.", "b)" -> "B"
  return s.replace(/[\s().:]/g, "").toUpperCase();
}

/** Above this many questions a page is too long for Nano's small context/output, so it goes to the cloud. */
const ON_DEVICE_MAX_QUESTIONS = 15;
/** If Nano is unsure about this share of answers (or more), the page is re-read in the cloud. */
const LOW_CONFIDENCE_ESCALATION_SHARE = 0.25;

type ReadAnswer = {
  id: string;
  studentAnswer?: string;
  confidence?: GradedAnswer["confidence"];
  judgement?: "correct" | "partial" | "incorrect";
  feedback?: string;
};
type PageRead = {
  studentName?: string;
  answers?: ReadAnswer[];
  extraItems?: Array<{ label: string; studentAnswer: string }>;
};

/** Flexible cloud format: any number of items, open-answer judgements, extra items found on the page. */
const flexibleCloudSchema = Schema.object({
  properties: {
    studentName: Schema.string(),
    answers: Schema.array({
      items: Schema.object({
        properties: {
          id: Schema.string(),
          studentAnswer: Schema.string(),
          confidence: Schema.enumString({ enum: ["high", "medium", "low"] }),
          judgement: Schema.enumString({ enum: ["correct", "partial", "incorrect"] }),
          feedback: Schema.string(),
        },
        optionalProperties: ["judgement", "feedback"],
      }),
    }),
    extraItems: Schema.array({
      items: Schema.object({
        properties: { label: Schema.string(), studentAnswer: Schema.string() },
      }),
    }),
  },
  optionalProperties: ["extraItems"],
});

/** Grades what was read against the key. Exact/choice are checked in code; open answers use the cloud's judgement; ratings are recorded, not scored. */
function scorePage(key: AnswerKeyQuestion[], read: PageRead) {
  const readById = new Map((read.answers || []).map((a) => [String(a.id).trim(), a]));
  const answers: GradedAnswer[] = key.map((q) => {
    const type = q.type ?? "exact";
    const a = readById.get(q.id);
    const raw = (a?.studentAnswer ?? "").trim();
    const studentAnswer = type === "exact" || type === "choice" ? finalAnswer(raw) : raw;
    const confidence: GradedAnswer["confidence"] = studentAnswer ? a?.confidence ?? "medium" : "low";
    if (type === "rating") {
      return { id: q.id, studentAnswer, correct: false, confidence, type, graded: false, awardedPoints: 0 };
    }
    if (type === "open") {
      const j = a?.judgement ?? "incorrect";
      const awarded = !studentAnswer ? 0 : j === "correct" ? q.points : j === "partial" ? q.points / 2 : 0;
      return {
        id: q.id, studentAnswer, confidence, type, graded: true,
        correct: j === "correct" && !!studentAnswer,
        awardedPoints: awarded,
        feedback: a?.feedback,
      };
    }
    const correct =
      type === "choice"
        ? !!studentAnswer && normalizeChoice(studentAnswer) === normalizeChoice(q.correctAnswer)
        : isAnswerCorrect(studentAnswer, q.correctAnswer);
    return { id: q.id, studentAnswer, correct, confidence, type, graded: true, awardedPoints: correct ? q.points : 0 };
  });
  const maxScore = key.filter((q) => (q.type ?? "exact") !== "rating").reduce((s, q) => s + q.points, 0);
  const score = answers.reduce((s, a) => s + (a.awardedPoints ?? 0), 0);
  return { answers, score, maxScore };
}

/** Checks whether Nano's strict read is good enough; returns a reason to escalate, or null. */
function weakReadReason(key: AnswerKeyQuestion[], read: PageRead | null): string | null {
  if (!read || !Array.isArray(read.answers)) return "on-device output could not be parsed";
  const ids = new Set(read.answers.map((a) => String(a.id).trim()));
  const missing = key.filter((q) => !ids.has(q.id)).length;
  if (missing > 0) return `on-device read missed ${missing} question${missing > 1 ? "s" : ""}`;
  // Nano's yes/no flag for "extra questions" proved unreliable, so we only trust ids it actually read.
  const keyIds = new Set(key.map((q) => q.id));
  const extra = read.answers.filter((a) => !keyIds.has(String(a.id).trim()) && (a.studentAnswer ?? "").trim()).length;
  if (extra > 0) return `page has ${extra} question${extra > 1 ? "s" : ""} not in the answer key`;
  const low = read.answers.filter((a) => !a.studentAnswer || a.confidence === "low").length;
  // One unclear answer is left for the teacher to review; two or more means the page is re-read in the cloud.
  if (low >= 2 || low / Math.max(1, key.length) >= LOW_CONFIDENCE_ESCALATION_SHARE) {
    return `${low} unclear answers, re-read in cloud`;
  }
  return null;
}

const ON_DEVICE_TIMEOUT_MS = 25_000;
const TRANSCRIBER_ROLE = "Role: exam transcriber. Copy what the child wrote; never solve, never correct.";

/** Short prompt and compact reply (the same shape the Android app uses), so the small model answers fast. */
function compactPrompt(key: AnswerKeyQuestion[], roster: string[]): string {
  const ids = key.map((q) => q.id);
  const shape = JSON.stringify({ name: "", a: Object.fromEntries(ids.map((i) => [i, ""])), u: [] });
  const hints = key
    .filter((q) => q.type === "choice" || q.type === "rating")
    .map((q) => `question ${q.id}: answer with the ${q.type === "choice" ? "letter" : "number or option chosen"}`)
    .join("; ");
  return [
    roster.length
      ? `name: the student is one of: ${roster.join(", ")}. Reply with the closest one; if the page shows no name, "".`
      : 'name: the student\'s name written on the page, or "".',
    `a: for questions ${ids.join(", ")}, the child's final answer only (after "=" or in the answer box). Unreadable or blank: "".`,
    hints,
    "Children often scratch out a first try and rewrite beside or underneath. A number with lines through it is NOT the answer; the clean number next to it or below it is.",
    "u: question numbers you could not read clearly, otherwise [].",
    `Reply with one line of minified JSON, no code fence: ${shape}`,
  ].filter(Boolean).join("\n");
}

function compactSchema(key: AnswerKeyQuestion[]): Record<string, unknown> {
  const ids = key.map((q) => q.id);
  return {
    type: "object",
    properties: {
      name: { type: "string" },
      a: { type: "object", properties: Object.fromEntries(ids.map((i) => [i, { type: "string" }])), required: ids },
      u: { type: "array", items: { type: "string" } },
    },
    required: ["name", "a", "u"],
  };
}

function parseCompact(raw: string): PageRead | null {
  try {
    const o = JSON.parse(extractJsonObject(raw)) as { name?: string; a?: Record<string, unknown>; u?: unknown[] };
    if (!o.a) return null;
    const unsure = new Set((o.u ?? []).map((x) => String(x).replace(/^q/i, "")));
    return {
      studentName: o.name ?? "",
      answers: Object.entries(o.a).map(([id, v]) => ({
        id: id.replace(/^q/i, ""),
        studentAnswer: String(v ?? ""),
        confidence: unsure.has(id) ? "low" : "high",
      })),
    };
  } catch {
    return null;
  }
}

/**
 * Hybrid grading with smart escalation:
 *  1. Simple pages (short answers / multiple choice / ratings, up to 15 items) -> Nano reads them with a strict JSON format.
 *  2. Pages with open answers, or longer pages -> straight to the cloud with a flexible format.
 *  3. If Nano's read looks weak (missing items, unparseable, too unsure, unknown questions) -> re-read in the cloud.
 * The model only reads; right/wrong is decided in code (except open answers, judged by the cloud against the teacher's model answer).
 */
export async function gradeWorksheetPhoto(
  file: File,
  mode: InferenceMode = InferenceMode.PREFER_ON_DEVICE,
  customKey?: AnswerKeyQuestion[],
  cloudModel?: string,
  roster: string[] = []
): Promise<GradeResult> {
  const { ai } = getFirebaseServices();
  const activeCloudModel = cloudModel || getCachedRuntimeConfig().cloudModel;
  const key: AnswerKeyQuestion[] =
    customKey && customKey.length > 0 ? customKey : (sampleData.assignment.questions as AnswerKeyQuestion[]);
  const resized = await resizeImageToBase64(file, 1024);
  const image = { type: "inlineData" as const, inlineData: { mimeType: resized.mimeType, data: resized.data } };
  const start = performance.now();

  const hasOpen = key.some((q) => q.type === "open");
  let escalation: string | undefined;
  if (hasOpen) escalation = "page has open-answer questions";
  else if (key.length > ON_DEVICE_MAX_QUESTIONS) escalation = `page has ${key.length} questions (on-device limit ${ON_DEVICE_MAX_QUESTIONS})`;

  // Step 1: strict on-device read for simple pages.
  if (!escalation && mode !== InferenceMode.ONLY_IN_CLOUD) {
    const model = getGenerativeModel(ai, {
      mode,
      inCloudParams: {
        model: activeCloudModel,
        generationConfig: { temperature: 0, maxOutputTokens: 1024, responseMimeType: "application/json" },
      },
      onDeviceParams: {
        createOptions: {
          expectedInputs: [{ type: "image" }, { type: "text" }],
          initialPrompts: [{ role: "system", content: [{ type: "text", value: TRANSCRIBER_ROLE }] }],
        },
        promptOptions: { responseConstraint: compactSchema(key) },
      },
    });
    // A stalled on-device session must not freeze the page: after 25 s the cloud takes over.
    const result = await Promise.race([
      model.generateContent([compactPrompt(key, roster), image]),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), ON_DEVICE_TIMEOUT_MS)),
    ]);
    if (!result) {
      escalation = "on-device model too slow, read in cloud";
    } else {
      const rawJson = result.response.text();
      const read = parseCompact(rawJson);
      const engine = detectInferenceSource(result);
      const weak = weakReadReason(key, read);
      if (!weak && read) {
        const graded = scorePage(key, read);
        return {
          payload: { studentName: read.studentName || "", answers: graded.answers },
          score: graded.score,
          maxScore: graded.maxScore,
          engine,
          modelUsed: engine === "on-device" ? "Gemini Nano" : activeCloudModel,
          latencyMs: Math.round(performance.now() - start),
          rawJson,
        };
      }
      escalation = weak ?? "on-device read failed";
    }
  }

  // Step 2: flexible cloud read (open answers judged against the teacher's model answer).
  const cloudPrompt = [
    "You read and check a student's handwritten worksheet photo for a teacher.",
    "Questions (id | type | teacher's answer or model answer | points):",
    ...key.map((q) => `${q.id} | ${q.type ?? "exact"} | ${q.correctAnswer || "(none)"} | ${q.points}`),
    "For every question id, copy the student's answer exactly as written and give a confidence.",
    "Only for 'open' questions: set judgement (correct/partial/incorrect) by comparing with the model answer, and a one-sentence feedback for the student.",
    "Do not judge other question types (they are checked by the app).",
    "If the page has other items not in the list (extra questions, ratings, comments), add them to extraItems with a short label.",
    "Copy the student's name from the top of the page.",
  ].join("\n");
  const cloudModelInstance = getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: {
      model: activeCloudModel,
      generationConfig: { temperature: 0, responseMimeType: "application/json", responseSchema: flexibleCloudSchema },
    },
  });
  const cloudResult = await cloudModelInstance.generateContent([cloudPrompt, image]);
  const cloudRaw = cloudResult.response.text();
  const cloudRead = JSON.parse(cloudRaw) as PageRead;
  const graded = scorePage(key, cloudRead);
  return {
    payload: { studentName: cloudRead.studentName || "", answers: graded.answers },
    score: graded.score,
    maxScore: graded.maxScore,
    engine: "cloud",
    modelUsed: activeCloudModel,
    latencyMs: Math.round(performance.now() - start),
    rawJson: cloudRaw,
    escalation,
    extraItems: cloudRead.extraItems?.filter((x) => x.label || x.studentAnswer),
  };
}

const keyDraftSchema = Schema.object({
  properties: {
    questions: Schema.array({
      items: Schema.object({
        properties: {
          id: Schema.string(),
          prompt: Schema.string(),
          correctAnswer: Schema.string(),
          type: Schema.enumString({ enum: ["exact", "choice", "rating", "open"] }),
          skillCode: Schema.string(),
        },
      }),
    }),
  },
});

/** Drafts an answer key from photos of a blank worksheet. The teacher must check and approve it before it is used. */
export async function draftAnswerKey(files: File[], cloudModel?: string): Promise<AnswerKeyQuestion[]> {
  const { ai } = getFirebaseServices();
  const model = getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: {
      model: cloudModel || getCachedRuntimeConfig().cloudModel,
      generationConfig: { temperature: 0, responseMimeType: "application/json", responseSchema: keyDraftSchema },
    },
  });
  const prompt = [
    "You prepare the answer key of a worksheet for a teacher, from the photo(s) of the worksheet.",
    "List every question in page order. id = the printed question number. prompt = the printed question.",
    "Solve each question yourself. Ignore any handwriting or filled-in answers on the page.",
    "correctAnswer = the final answer only, no working. Simplify fractions (like 3/4). For multiple choice give only the letter. For open questions give a short model answer.",
    "type: exact (number, word, fraction), choice (multiple choice), open (sentence answer), rating (opinion scale, leave correctAnswer empty).",
    "skillCode: M5.MUL, M5.DIV, M5.FRC or M5.DEC when it fits, otherwise a topic name of one or two words.",
    "If you cannot read a question or cannot answer it for sure, leave correctAnswer empty. Never invent questions.",
  ].join("\n");
  const images = await Promise.all(
    files.slice(0, 4).map(async (f) => {
      const r = await resizeImageToBase64(f, 1600);
      return { type: "inlineData" as const, inlineData: { mimeType: r.mimeType, data: r.data } };
    })
  );
  const result = await model.generateContent([prompt, ...images]);
  const questions = normalizeKey((JSON.parse(result.response.text()) as { questions?: unknown }).questions);
  if (questions.length === 0) throw new Error("No questions found in this photo.");
  return questions;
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

const classSummarySchema = Schema.object({
  properties: {
    commonMistakes: Schema.array({
      items: Schema.object({
        properties: {
          questionId: Schema.string(),
          pattern: Schema.string(),
          count: Schema.integer(),
        },
      }),
    }),
    reteachSkills: Schema.array({ items: Schema.string() }),
    studentsNeedingHelp: Schema.array({ items: Schema.string() }),
  },
});

export async function generateClassSummary(
  studentsData: Array<{
    name: string;
    latestPct: number;
    mistakes: Array<{ id: string; skillCode: string; expected: string; got: string }>;
  }>,
  skills: Record<string, string> = {},
  cloudModel?: string
): Promise<{ summary: ClassSummaryPayload; latencyMs: number; modelUsed: string }> {
  const { ai } = getFirebaseServices();
  const activeCloudModel = cloudModel || getCachedRuntimeConfig().cloudModel;
  const start = performance.now();

  const model = getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: {
      model: activeCloudModel,
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 1024,
        responseMimeType: "application/json",
        responseSchema: classSummarySchema,
      },
    },
  });

  const prompt = [
    "You summarize class performance for a teacher using ONLY the provided submissions and curriculum skills.",
    Object.keys(skills).length ? `Skills: ${JSON.stringify(skills)}` : "Skills: use the skill codes found in the submissions.",
    `Student submissions: ${JSON.stringify(studentsData)}`,
    "Return up to 4 commonMistakes, up to 3 reteachSkills (include skill code), and studentsNeedingHelp (names).",
  ].join("\n");

  const res = await model.generateContent(prompt);
  const summary = JSON.parse(res.response.text()) as ClassSummaryPayload;
  return {
    summary,
    latencyMs: Math.round(performance.now() - start),
    modelUsed: activeCloudModel,
  };
}

export async function generateParentReportAndTranslate(
  studentFirstName: string,
  targetLanguage: string,
  score: number,
  maxScore: number,
  wrongAnswers: Array<{ id: string; skillCode: string; expected: string; got: string }>,
  skills: Record<string, string> = {},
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
    `Write EVERY text field in natural, warm, everyday ${targetLanguage}. Keep numbers, fractions and skill codes (like M5.FRC) exactly as given.`,
    `Student: ${studentFirstName}, latest worksheet score: ${score}/${maxScore}`,
    Object.keys(skills).length ? `Skills (code: description): ${JSON.stringify(skills)}` : "",
    `Mistakes on the latest worksheet (question, skill, expected, student wrote): ${JSON.stringify(wrongAnswers)}`,
    wrongAnswers.length === 0 ? "There were no mistakes: celebrate and suggest one stretch activity." : "",
    "Never invent scores, skills, or mistakes that are not listed above.",
  ].join("\n");

  const reportRes = await reportModel.generateContent(reportPrompt);
  const report = JSON.parse(reportRes.response.text()) as ParentReportPayload;

  // The model already wrote every field in the parent's language (one request instead of write + translate),
  // so the text is just the fields joined together.
  const translatedText = [
    report.summary,
    report.strengths.length ? `${report.strengths.join("; ")}.` : "",
    report.toPractice.length ? report.toPractice.map((p) => `${p.skill}: ${p.tip}`).join(" ") : "",
    report.progressNote,
  ]
    .filter(Boolean)
    .join(" ");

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
  _language: string,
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

  // Send ONLY the report text. Any instruction ("read this in Spanish...") would be spoken aloud by the TTS model;
  // it detects the language from the text itself.
  const res = await model.generateContent(text.trim());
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
