import type { StudentRecord, Submission } from "./data";

export type Status = "new" | "help" | "up" | "down" | "steady";

export const STATUS_LABEL: Record<Status, string> = {
  new: "Not graded",
  help: "Needs help",
  up: "Improving",
  down: "Slipping",
  steady: "On track",
};

/** Latest score, change vs the page before, average and a simple status for one student. */
export function perf(s: StudentRecord) {
  const vals = s.quizHistory.map((h) => h.pct);
  const latest = vals[vals.length - 1] as number | undefined;
  const prev = vals.length > 1 ? vals[vals.length - 2] : undefined;
  const delta = latest !== undefined && prev !== undefined ? latest - prev : 0;
  const avg = vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : undefined;
  let status: Status = "new";
  if (latest !== undefined) status = latest < 70 ? "help" : delta >= 5 ? "up" : delta <= -5 ? "down" : "steady";
  return { latest, prev, delta, avg, status, count: vals.length, vals };
}

const dayKey = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });

/** Class average over time: by day for real classes, by assessment for the sample class. */
export function classTrend(students: StudentRecord[], subs: Submission[]): Array<{ label: string; value: number }> {
  if (subs.length > 0) {
    const order: string[] = [];
    const buckets = new Map<string, number[]>();
    for (const s of subs) {
      const k = dayKey(s.gradedAt);
      if (!buckets.has(k)) {
        buckets.set(k, []);
        order.push(k);
      }
      buckets.get(k)!.push(s.pct);
    }
    return order.slice(-8).map((k) => ({ label: k, value: Math.round(buckets.get(k)!.reduce((a, b) => a + b, 0) / buckets.get(k)!.length) }));
  }
  const full = students.filter((s) => s.quizHistory.length >= 4);
  if (full.length === 0) return [];
  return [0, 1, 2, 3].map((i) => ({
    label: full[0].quizHistory[i].label,
    value: Math.round(full.reduce((a, s) => a + s.quizHistory[i].pct, 0) / full.length),
  }));
}

export const fmtDate = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
