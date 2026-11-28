import type { AnswerKeyQuestion, QuestionType } from "../hybridAi";

const TYPES: QuestionType[] = ["exact", "choice", "rating", "open"];

/** Cleans a key that came from the database or the model, so grading never sees missing or duplicate fields. */
export function normalizeKey(raw: unknown): AnswerKeyQuestion[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const text = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");
  return raw.slice(0, 60).map((item, i) => {
    const q = (item ?? {}) as Record<string, unknown>;
    let id = text(q.id).replace(/^(question|q)\s*/i, "").replace(/[.):]+$/, "") || String(i + 1);
    while (seen.has(id)) id = `${id}b`;
    seen.add(id);
    return {
      id,
      prompt: text(q.prompt),
      correctAnswer: text(q.correctAnswer),
      points: typeof q.points === "number" && q.points > 0 ? q.points : 1,
      skillCode: text(q.skillCode) || "GEN",
      type: TYPES.includes(q.type as QuestionType) ? (q.type as QuestionType) : "exact",
    };
  });
}

/** Questions that can be marked: everything with an answer, plus ratings (recorded, never scored). */
export const usableKey = (key: AnswerKeyQuestion[]) => key.filter((q) => q.type === "rating" || q.correctAnswer.trim());
