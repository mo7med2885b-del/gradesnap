/*
 * The teacher's approved answer key. A real class keeps it in classes/{classId}/answerKey/current (the same
 * document the Android app uses); the no-sign-up sample class keeps it in this browser only.
 */
import { doc, onSnapshot, setDoc } from "firebase/firestore";
import { getFirebaseServices } from "../firebase";
import type { AnswerKeyQuestion } from "../hybridAi";
import { normalizeKey } from "./keyShape";

export interface SavedKey {
  questions: AnswerKeyQuestion[];
  /** "ai" = drafted by Gemini, then approved by the teacher. */
  source: "teacher" | "ai";
  updatedAt: number;
}

const LOCAL = "gradesnap_sample_key";
const ref = (classId: string) => doc(getFirebaseServices().db, "classes", classId, "answerKey", "current");

function parse(data: unknown): SavedKey | null {
  const d = data as Partial<SavedKey> | null | undefined;
  if (!d || !Array.isArray(d.questions)) return null;
  return { questions: normalizeKey(d.questions), source: d.source === "ai" ? "ai" : "teacher", updatedAt: Number(d.updatedAt) || 0 };
}

let ownWrite = 0;

export function saveAnswerKey(classId: string, key: SavedKey, onError: (e: unknown) => void) {
  ownWrite = key.updatedAt;
  // Not awaited on purpose: offline writes queue locally and sync later.
  void setDoc(ref(classId), key).catch(onError);
}

export function subscribeAnswerKey(classId: string, cb: (key: SavedKey | null) => void, onError: (e: unknown) => void) {
  let first = true;
  return onSnapshot(
    ref(classId),
    // Metadata changes are needed to learn when the server confirms that no key exists.
    { includeMetadataChanges: true },
    (snap) => {
      // An empty cache is not an answer while we are online: wait for the server.
      if (!snap.exists() && snap.metadata.fromCache && navigator.onLine) return;
      const key = parse(snap.data());
      // Skip echoes of this tab's own typing, so the cursor never jumps.
      if (!first && (snap.metadata.hasPendingWrites || key?.updatedAt === ownWrite)) return;
      first = false;
      cb(key);
    },
    onError
  );
}

export function loadLocalKey(): SavedKey | null {
  try {
    return parse(JSON.parse(localStorage.getItem(LOCAL) ?? "null"));
  } catch {
    return null;
  }
}

export function storeLocalKey(key: SavedKey | null) {
  try {
    if (key) localStorage.setItem(LOCAL, JSON.stringify(key));
    else localStorage.removeItem(LOCAL);
  } catch {
    /* private window: the key just lasts until reload */
  }
}
