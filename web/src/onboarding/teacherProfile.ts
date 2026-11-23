import { collection, doc, getDoc, getDocs, serverTimestamp, writeBatch } from "firebase/firestore";
import { getFirebaseServices } from "../firebase";
import { AVATAR_IDS } from "../lib/avatars";

export interface TeacherProfile {
  displayName: string;
  role: string;
  school: string;
  grade: string;
  subject: string;
  defaultParentLanguage: string;
  classId: string;
  className: string;
}

export interface RosterStudent {
  id: string;
  firstName: string;
  lastName: string;
  parentLanguage: string;
  avatar?: string;
}

export interface TeacherClass {
  profile: TeacherProfile;
  students: RosterStudent[];
}

/** One main class per teacher for now; the id is stable so re-running onboarding overwrites it. */
export function mainClassId(uid: string): string {
  return `${uid}_main`;
}

/** Returns the teacher's saved profile and roster, or null if onboarding was never finished. */
export async function loadTeacherClass(uid: string): Promise<TeacherClass | null> {
  const { db } = getFirebaseServices();
  const profileSnap = await getDoc(doc(db, "teachers", uid));
  if (!profileSnap.exists()) return null;
  const profile = profileSnap.data() as TeacherProfile;
  if (!profile.classId) return null;
  const studentsSnap = await getDocs(collection(db, "classes", profile.classId, "students"));
  const students = studentsSnap.docs
    .map((d) => ({ id: d.id, ...(d.data() as Omit<RosterStudent, "id">) }))
    .sort((a, b) => a.firstName.localeCompare(b.firstName));
  return { profile, students };
}

/** Saves profile, class and roster in one atomic batch (works offline; Firestore syncs later). */
export async function saveOnboarding(
  uid: string,
  profile: Omit<TeacherProfile, "classId">,
  students: Array<Omit<RosterStudent, "id">>
): Promise<TeacherClass> {
  const { db } = getFirebaseServices();
  const classId = mainClassId(uid);
  const batch = writeBatch(db);

  // Class doc first: security rules check ownerUid on it for the students subcollection.
  batch.set(doc(db, "classes", classId), {
    ownerUid: uid,
    name: profile.className,
    grade: profile.grade,
    subject: profile.subject,
    defaultParentLanguage: profile.defaultParentLanguage,
    createdAt: serverTimestamp(),
  });

  const saved: RosterStudent[] = students.map((s, i) => {
    const id = `s${String(i + 1).padStart(2, "0")}`;
    batch.set(doc(db, "classes", classId, "students", id), {
      firstName: s.firstName,
      lastName: s.lastName,
      parentLanguage: s.parentLanguage,
      avatar: AVATAR_IDS[i % AVATAR_IDS.length],
    });
    return { id, ...s, avatar: AVATAR_IDS[i % AVATAR_IDS.length] };
  });

  const fullProfile: TeacherProfile = { ...profile, classId };
  batch.set(doc(db, "teachers", uid), { ...fullProfile, onboardedAt: serverTimestamp() });

  await batch.commit();
  return { profile: fullProfile, students: saved };
}

/**
 * Parses a pasted roster. One student per line: "First Last, Language" or "First Last" (uses the default language).
 * Also accepts tabs (pasting from a spreadsheet).
 */
export function parseRoster(text: string, defaultLanguage: string): Array<Omit<RosterStudent, "id">> {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [namePart, langPart] = line.split(/[,\t;]/).map((p) => p.trim());
      const words = (namePart || "").split(/\s+/).filter(Boolean);
      return {
        firstName: words[0] ?? "",
        lastName: words.slice(1).join(" "),
        parentLanguage: langPart || defaultLanguage,
      };
    })
    .filter((s) => s.firstName);
}
