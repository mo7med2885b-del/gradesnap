/*
 * Hybrid text, same rules as the Android app: the app computes the facts, the on-device model only words
 * them, the cloud takes over when needed. Every number in the facts must survive or the reply is rejected.
 */
import { getGenerativeModel, InferenceMode } from "firebase/ai";
import { getCachedRuntimeConfig, getFirebaseServices } from "../firebase";
import { withRetry } from "../hybridAi";

const SKILLS: Record<string, string> = { "M5.MUL": "multiplication", "M5.DIV": "division", "M5.FRC": "fractions", "M5.DEC": "decimals" };
export const skillName = (code: string) => SKILLS[code] ?? code;

/** Languages tried on Chrome's built-in model first; every other language goes straight to the cloud. */
const ON_DEVICE: Record<string, string> = { English: "en", Spanish: "es" };

export interface Written {
  text: string;
  onDevice: boolean;
}

export interface FactStudent {
  firstName: string;
  lastName: string;
  latestPct: number;
  skillScores: Record<string, number>;
  recentMistakes: { id: string; skillCode: string; expected: string; got: string }[];
}

export function reportFacts(s: FactStudent): string {
  const lines = [`${s.firstName} scored ${s.latestPct}% on the latest maths worksheet.`];
  const m = s.recentMistakes[0];
  // Never praise the same skill the report asks the child to practise.
  const strong = Object.entries(s.skillScores).filter(([k, v]) => v >= 80 && k.startsWith("M5") && k !== m?.skillCode).sort((a, b) => b[1] - a[1])[0];
  if (strong) lines.push(`${s.firstName} did well in ${skillName(strong[0])}.`);
  if (!m) lines.push("Every answer was right. Well done!");
  else if (m.got === "Needs revision") lines.push(`To improve: ${m.expected}`);
  else {
    lines.push(`${s.firstName} needs more practice in ${skillName(m.skillCode)}: on question ${m.id} the answer is ${m.expected}, and ${s.firstName} wrote ${m.got || "nothing"}.`);
    lines.push(`At home, you can practise a few ${skillName(m.skillCode)} questions together for ten minutes.`);
  }
  return lines.join("\n");
}

function grounded(source: string, out: string): boolean {
  return !out.includes("[") && (source.match(/\d+/g) ?? []).every((n) => out.includes(n));
}

async function onDevice(prompt: string, lang: string): Promise<string | null> {
  try {
    const { ai } = getFirebaseServices();
    const model = getGenerativeModel(ai, {
      mode: InferenceMode.ONLY_ON_DEVICE,
      onDeviceParams: { createOptions: { expectedOutputs: [{ type: "text", languages: [lang] }] } },
    });
    const result = await Promise.race([
      model.generateContent(prompt),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 25_000)),
    ]);
    return result?.response.text().trim() || null;
  } catch {
    return null; // no built-in model in this browser
  }
}

async function cloud(prompt: string): Promise<string> {
  const { ai } = getFirebaseServices();
  const model = getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: { model: getCachedRuntimeConfig().cloudModel, generationConfig: { temperature: 0.2 } },
  });
  const result = await withRetry(() => model.generateContent(prompt));
  const text = result.response.text().trim();
  if (!text) throw new Error("Empty reply");
  return text;
}

async function word(facts: string, prompt: string, language: string, mustKeep: string[] = []): Promise<Written> {
  const code = ON_DEVICE[language];
  if (code) {
    const local = await onDevice(prompt, code);
    if (local && grounded(facts, local) && mustKeep.every((k) => local.toLowerCase().includes(k.toLowerCase()))) return { text: local, onDevice: true };
  }
  return { text: await cloud(prompt), onDevice: false };
}

export function writeReport(s: FactStudent, language: string): Promise<Written> {
  const facts = reportFacts(s);
  const prompt = [
    language === "English"
      ? "Rewrite these sentences as one warm note to the child's parent in simple English."
      : `Translate these sentences into natural ${language} for the child's parent.`,
    "Keep every fact and number exactly. Add nothing: no greeting name, no placeholders, no extra advice.",
    facts,
    "Reply with the note only.",
  ].join("\n");
  return word(facts, prompt, language);
}

export interface ClassStats {
  common: { id: string; skill: string; count: number }[];
  reteach: string[];
  help: string[];
  planFacts: string;
}

/** Exact counting: no model is needed to know what the class got wrong. */
export function classStats(students: FactStudent[]): ClassStats {
  const mistakes = students.flatMap((s) => s.recentMistakes.filter((m) => m.got !== "Needs revision"));
  const tally = <K extends string>(keys: K[]) =>
    [...keys.reduce((m, k) => m.set(k, (m.get(k) ?? 0) + 1), new Map<K, number>())].sort((a, b) => b[1] - a[1]);
  const common = tally(mistakes.map((m) => `${m.id}|${m.skillCode}`)).slice(0, 4).map(([k, count]) => {
    const [id, code] = k.split("|");
    return { id, skill: skillName(code), count };
  });
  const reteach = tally(mistakes.map((m) => skillName(m.skillCode))).slice(0, 3).map(([k]) => k);
  const help = students.filter((s) => s.latestPct < 70).sort((a, b) => a.latestPct - b.latestPct).map((s) => `${s.firstName} ${s.lastName}`.trim());
  const first = common.find((c) => c.skill === reteach[0]);
  const planFacts = [
    reteach[0] ? `Tomorrow, spend ten minutes on ${reteach[0]}${first ? `, starting with question ${first.id}.` : "."}` : "",
    help.length ? `Check in with ${help.join(" and ")}.` : "Everyone is at 70% or above.",
  ].filter(Boolean).join(" ");
  return { common, reteach, help, planFacts };
}

export function writePlan(stats: ClassStats): Promise<Written> {
  const prompt = `Rewrite this lesson plan note for a teacher in two short, friendly sentences. Keep every name, number and topic. Add nothing.\n${stats.planFacts}\nReply with the note only.`;
  const keep = [...stats.reteach.slice(0, 1), ...stats.help, ...(stats.reteach.length ? ["ten minutes"] : [])];
  return word(stats.planFacts, prompt, "English", keep);
}
