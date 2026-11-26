import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  writeBatch,
} from "firebase/firestore";
import { getFirebaseServices } from "../firebase";

export interface StudentRecord {
  id: string;
  firstName: string;
  lastName: string;
  parentLanguage: string;
  avatar?: string;
  quizHistory: Array<{ label: string; pct: number }>;
  skillScores: Record<string, number>;
  recentMistakes: Array<{ id: string; skillCode: string; expected: string; got: string }>;
  last?: { score: number; max: number; title: string };
  lastEngine?: "on-device" | "cloud";
}

export interface SubmissionAnswer {
  id: string;
  studentAnswer: string;
  correct: boolean;
  confidence: string;
  skillCode: string;
  expected: string;
}

/** One graded page. Same shape is written by the web app and the Android app (classes/{classId}/submissions). */
export interface Submission {
  studentId: string;
  studentName: string;
  title: string;
  score: number;
  maxScore: number;
  pct: number;
  engine: "on-device" | "cloud";
  answers: SubmissionAnswer[];
  gradedAt: number;
  source: "web" | "android";
}

export function saveSubmission(classId: string, sub: Submission, onError: (e: unknown) => void) {
  const { db } = getFirebaseServices();
  // Not awaited on purpose: offline writes queue locally and sync later.
  void setDoc(doc(collection(db, "classes", classId, "submissions")), sub).catch(onError);
}

export function subscribeSubmissions(classId: string, cb: (subs: Submission[]) => void) {
  const { db } = getFirebaseServices();
  return onSnapshot(
    query(collection(db, "classes", classId, "submissions")),
    (snap) => cb(snap.docs.map((d) => d.data() as Submission).sort((a, b) => a.gradedAt - b.gradedAt)),
    () => cb([])
  );
}

const shortDate = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });

/** Builds each student's history, skills and recent mistakes from their saved pages. */
export function deriveStudents(
  roster: Array<{ id: string; firstName: string; lastName: string; parentLanguage: string; avatar?: string }>,
  subs: Submission[]
): StudentRecord[] {
  return roster.map((r) => {
    const mine = subs.filter((s) => s.studentId === r.id);
    const skillTotals: Record<string, { ok: number; all: number }> = {};
    // Essay feedback is not a curriculum skill, so essays stay out of the skill scores.
    for (const s of mine.filter((m) => m.title !== "Essay")) {
      for (const a of s.answers) {
        const t = (skillTotals[a.skillCode || "GEN"] ??= { ok: 0, all: 0 });
        t.all += 1;
        if (a.correct) t.ok += 1;
      }
    }
    const lastSub = mine[mine.length - 1];
    return {
      ...r,
      quizHistory: mine.slice(-4).map((s) => ({ label: shortDate(s.gradedAt), pct: s.pct })),
      skillScores: Object.fromEntries(
        Object.entries(skillTotals).map(([k, v]) => [k, Math.round((v.ok / Math.max(1, v.all)) * 100)])
      ),
      recentMistakes: lastSub
        ? lastSub.answers
            .filter((a) => !a.correct)
            .slice(0, 8)
            .map((a) => ({ id: a.id, skillCode: a.skillCode, expected: a.expected, got: a.studentAnswer }))
        : [],
      last: lastSub ? { score: lastSub.score, max: lastSub.maxScore, title: lastSub.title } : undefined,
      lastEngine: lastSub?.engine,
    };
  });
}

// ---------- Parent share links (voice note kept in small chunks: Firestore docs are limited to 1 MB) ----------

const CHUNK_CHARS = 700_000;

export interface SharedReport {
  firstName: string;
  translatedText: string;
  language: string;
  audioDataUrl?: string;
}

export async function saveSharedReport(
  uid: string,
  token: string,
  report: { firstName: string; translatedText: string; language: string; audioDataUrl?: string | null }
) {
  const { db } = getFirebaseServices();
  const batch = writeBatch(db);
  let chunks: string[] = [];
  let audioMime = "";
  if (report.audioDataUrl) {
    const m = /^data:([^;]+);base64,(.*)$/.exec(report.audioDataUrl);
    if (m) {
      audioMime = m[1];
      for (let i = 0; i < m[2].length; i += CHUNK_CHARS) chunks.push(m[2].slice(i, i + CHUNK_CHARS));
    }
  }
  batch.set(doc(db, "sharedReports", token), {
    ownerUid: uid,
    firstName: report.firstName,
    translatedText: report.translatedText,
    language: report.language,
    audioMime,
    audioChunks: chunks.length,
    createdAt: serverTimestamp(),
  });
  chunks.forEach((data, i) => batch.set(doc(db, "sharedReports", token, "audio", String(i)), { data, ownerUid: uid }));
  await batch.commit();
}

export async function loadSharedReport(token: string): Promise<SharedReport | null> {
  const { db } = getFirebaseServices();
  const snap = await getDoc(doc(db, "sharedReports", token));
  if (!snap.exists()) return null;
  const d = snap.data() as SharedReport & { audioMime?: string; audioChunks?: number; audioDataUrl?: string };
  let audioDataUrl = d.audioDataUrl || "";
  if (d.audioChunks && d.audioChunks > 0) {
    const parts = await Promise.all(
      Array.from({ length: d.audioChunks }, (_, i) => getDoc(doc(db, "sharedReports", token, "audio", String(i))))
    );
    audioDataUrl = `data:${d.audioMime || "audio/wav"};base64,${parts.map((p) => (p.data() as { data: string }).data).join("")}`;
  }
  return { firstName: d.firstName, translatedText: d.translatedText, language: d.language, audioDataUrl };
}

// ---------- Class roster (live) ----------

export interface RosterEntry {
  id: string;
  firstName: string;
  lastName: string;
  parentLanguage: string;
  avatar?: string;
}

export function subscribeStudents(classId: string, cb: (students: RosterEntry[]) => void) {
  const { db } = getFirebaseServices();
  return onSnapshot(
    collection(db, "classes", classId, "students"),
    (snap) =>
      cb(
        snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<RosterEntry, "id">) }))
          .sort((a, b) => a.firstName.localeCompare(b.firstName))
      ),
    () => undefined
  );
}

export function saveStudent(classId: string, s: RosterEntry, onError: (e: unknown) => void) {
  const { db } = getFirebaseServices();
  void setDoc(
    doc(db, "classes", classId, "students", s.id),
    { firstName: s.firstName, lastName: s.lastName, parentLanguage: s.parentLanguage, avatar: s.avatar ?? "" },
    { merge: true }
  ).catch(onError);
}

export function removeStudent(classId: string, id: string, onError: (e: unknown) => void) {
  const { db } = getFirebaseServices();
  void deleteDoc(doc(db, "classes", classId, "students", id)).catch(onError);
}

// ---------- Reports sent to parents (history per student) ----------

export interface ReportRecord {
  studentId: string;
  studentName: string;
  language: string;
  text: string;
  shareUrl: string;
  hasAudio: boolean;
  createdAt: number;
}

export function saveReportRecord(classId: string, r: ReportRecord, onError: (e: unknown) => void) {
  const { db } = getFirebaseServices();
  void setDoc(doc(collection(db, "classes", classId, "reports")), r).catch(onError);
}

export function subscribeReports(classId: string, cb: (r: ReportRecord[]) => void) {
  const { db } = getFirebaseServices();
  return onSnapshot(
    query(collection(db, "classes", classId, "reports")),
    (snap) => cb(snap.docs.map((d) => d.data() as ReportRecord).sort((a, b) => b.createdAt - a.createdAt)),
    () => cb([])
  );
}