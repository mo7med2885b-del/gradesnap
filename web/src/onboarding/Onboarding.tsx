import { useMemo, useState } from "react";
import {
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  signInAnonymously,
  signInWithEmailAndPassword,
  signInWithPopup,
  updateProfile,
  type User,
} from "firebase/auth";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Cpu,
  Database,
  GraduationCap,
  Languages,
  Loader2,
  Lock,
  Mail,
  Plus,
  School,
  Trash2,
  UserRound,
  Users,
} from "lucide-react";
import { getFirebaseServices } from "../firebase";
import { parseRoster, saveOnboarding, type RosterStudent, type TeacherClass } from "./teacherProfile";
import "./onboarding.css";

const LANGUAGES = ["English", "Arabic", "French", "Swahili", "Hindi", "Spanish", "Portuguese", "Urdu", "Bengali", "Hausa", "Yoruba", "Amharic"];
const ROLES = ["Class teacher", "Subject teacher", "Head of department", "Tutor", "Teaching assistant"];
const SUBJECTS = ["Maths", "Science", "English", "Languages", "Social studies", "Other"];

type Step = "account" | "profile" | "class" | "done";
type StudentDraft = Omit<RosterStudent, "id">;

function friendlyAuthError(err: unknown): string {
  const code = (err as { code?: string })?.code ?? "";
  switch (code) {
    case "auth/email-already-in-use": return "That email already has an account. Choose \"Sign in\" instead.";
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found": return "Email or password is not right.";
    case "auth/weak-password": return "Use a password with at least 6 characters.";
    case "auth/invalid-email": return "That email address doesn't look right.";
    case "auth/popup-closed-by-user":
    case "auth/cancelled-popup-request": return "Google sign-in was closed before it finished.";
    case "auth/operation-not-allowed": return "This sign-in method isn't turned on for GradeSnap yet.";
    case "auth/network-request-failed": return "No connection. Check your internet and try again.";
    default: return err instanceof Error ? err.message : "Something went wrong. Please try again.";
  }
}

interface OnboardingProps {
  /** Signed-in teacher who hasn't finished setup yet (skips the account step). */
  user?: User | null;
  onFinished: (data: TeacherClass) => void;
}

export default function Onboarding({ user, onFinished }: OnboardingProps) {
  const [step, setStep] = useState<Step>(user ? "profile" : "account");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Account
  const [authMode, setAuthMode] = useState<"signup" | "signin">("signup");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  // Profile
  const [displayName, setDisplayName] = useState(user?.displayName ?? "");
  const [role, setRole] = useState(ROLES[0]);
  const [school, setSchool] = useState("");
  const [grade, setGrade] = useState("Grade 5");
  const [subject, setSubject] = useState(SUBJECTS[0]);
  const [defaultLanguage, setDefaultLanguage] = useState("English");

  // Class
  const [className, setClassName] = useState("");
  const [students, setStudents] = useState<StudentDraft[]>([{ firstName: "", lastName: "", parentLanguage: "English" }]);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");

  const [saved, setSaved] = useState<TeacherClass | null>(null);

  const validStudents = useMemo(() => students.filter((s) => s.firstName.trim()), [students]);
  const steps: Array<{ id: Step; label: string }> = [
    { id: "account", label: "Account" },
    { id: "profile", label: "About you" },
    { id: "class", label: "Your class" },
    { id: "done", label: "Ready" },
  ];
  const stepIndex = steps.findIndex((s) => s.id === step);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(friendlyAuthError(err));
    } finally {
      setBusy(false);
    }
  }

  function afterSignIn(u: User) {
    if (u.displayName && !displayName) setDisplayName(u.displayName);
    setStep("profile");
  }

  const onGoogle = () =>
    run(async () => {
      const { auth } = getFirebaseServices();
      const cred = await signInWithPopup(auth, new GoogleAuthProvider());
      afterSignIn(cred.user);
    });

  const onEmail = () =>
    run(async () => {
      const { auth } = getFirebaseServices();
      const cred =
        authMode === "signup"
          ? await createUserWithEmailAndPassword(auth, email.trim(), password)
          : await signInWithEmailAndPassword(auth, email.trim(), password);
      afterSignIn(cred.user);
    });

  const onSample = () =>
    run(async () => {
      const { auth } = getFirebaseServices();
      await signInAnonymously(auth); // Root shows the sample class for guest sessions
    });

  function setStudent(i: number, patch: Partial<StudentDraft>) {
    setStudents((prev) => prev.map((s, idx) => (idx === i ? { ...s, ...patch } : s)));
  }

  function applyPaste() {
    const parsed = parseRoster(pasteText, defaultLanguage);
    if (parsed.length === 0) {
      setError("No names found. Put one student per line, like: Amina Hassan, Arabic");
      return;
    }
    setStudents((prev) => [...prev.filter((s) => s.firstName.trim()), ...parsed]);
    setPasteText("");
    setPasteOpen(false);
    setError(null);
  }

  const onFinishClass = () =>
    run(async () => {
      const { auth } = getFirebaseServices();
      const u = auth.currentUser;
      if (!u) throw new Error("Your session ended. Please sign in again.");
      if (displayName.trim() && u.displayName !== displayName.trim()) {
        await updateProfile(u, { displayName: displayName.trim() });
      }
      const data = await saveOnboarding(
        u.uid,
        {
          displayName: displayName.trim(),
          role,
          school: school.trim(),
          grade: grade.trim(),
          subject,
          defaultParentLanguage: defaultLanguage,
          className: className.trim() || `${grade.trim()} ${subject}`,
        },
        validStudents.map((s) => ({
          firstName: s.firstName.trim(),
          lastName: s.lastName.trim(),
          parentLanguage: s.parentLanguage,
        }))
      );
      setSaved(data);
      setStep("done");
    });

  const profileValid = displayName.trim() && school.trim() && grade.trim();
  const emailValid = /\S+@\S+\.\S+/.test(email.trim()) && password.length >= 6;

  return (
    <div className="ob-shell">
      <aside className="ob-brand" aria-hidden={false}>
        <div className="ob-brand-top">
          <img className="ob-logo" src="/logo.png" alt="GradeSnap" />
          <span className="ob-logo-text">GradeSnap</span>
        </div>
        <div className="ob-brand-body">
          <h1 className="ob-headline">Grade the stack tonight. Reach every parent tomorrow.</h1>
          <img
            className="ob-art"
            src="/onboarding-art.jpg"
            alt="A phone scanning a handwritten worksheet next to a laptop showing class charts"
            width={720}
            height={720}
          />
          <ul className="ob-points">
            <li>
              <span className="ob-point-icon"><Cpu size={17} /></span>
              <span><strong>Grades on your device.</strong> Gemini Nano reads handwriting on your phone or laptop: free, private, works offline.</span>
            </li>
            <li>
              <span className="ob-point-icon"><Languages size={17} /></span>
              <span><strong>Reports in every parent's language.</strong> Cloud Gemini writes, translates and reads each report aloud.</span>
            </li>
            <li>
              <span className="ob-point-icon"><Database size={17} /></span>
              <span><strong>Your class, saved by Firebase.</strong> Sign in on phone or web and your class is there, even offline.</span>
            </li>
          </ul>
        </div>
        <p className="ob-brand-foot">Firebase AI Logic · Authentication · Cloud Firestore · App Check</p>
      </aside>

      <main className="ob-main">
        <ol className="ob-steps" aria-label="Setup progress">
          {steps.map((s, i) => (
            <li key={s.id} className={`ob-step ${i < stepIndex ? "done" : ""} ${i === stepIndex ? "current" : ""}`}>
              <span className="ob-step-dot">{i < stepIndex ? <Check size={12} /> : i + 1}</span>
              <span className="ob-step-label">{s.label}</span>
            </li>
          ))}
        </ol>

        <section className="ob-card">
          {error && (
            <div className="ob-error" role="alert">{error}</div>
          )}

          {step === "account" && (
            <>
              <h2 className="ob-title">{authMode === "signup" ? "Create your teacher account" : "Welcome back"}</h2>
              <p className="ob-sub">Your classes and grades are saved securely in Firebase.</p>

              <button className="ob-btn ob-btn-google" onClick={onGoogle} disabled={busy}>
                <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
                  <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
                  <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
                  <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
                  <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
                </svg>
                Continue with Google
              </button>

              <div className="ob-divider"><span>or with email</span></div>

              <form
                className="ob-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (emailValid) onEmail();
                }}
              >
                <label className="ob-field">
                  <span className="ob-label">Email</span>
                  <span className="ob-input-wrap">
                    <Mail size={16} />
                    <input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@school.org" required />
                  </span>
                </label>
                <label className="ob-field">
                  <span className="ob-label">Password</span>
                  <span className="ob-input-wrap">
                    <Lock size={16} />
                    <input
                      type="password"
                      autoComplete={authMode === "signup" ? "new-password" : "current-password"}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={authMode === "signup" ? "At least 6 characters" : "Your password"}
                      minLength={6}
                      required
                    />
                  </span>
                </label>
                <button type="submit" className="ob-btn ob-btn-primary" disabled={busy || !emailValid}>
                  {busy ? <Loader2 size={16} className="spin" /> : null}
                  {authMode === "signup" ? "Create account" : "Sign in"}
                </button>
              </form>

              <p className="ob-switch">
                {authMode === "signup" ? "Already have an account?" : "New to GradeSnap?"}{" "}
                <button className="ob-link" onClick={() => { setAuthMode(authMode === "signup" ? "signin" : "signup"); setError(null); }}>
                  {authMode === "signup" ? "Sign in" : "Create an account"}
                </button>
              </p>

              <button className="ob-btn ob-btn-ghost" onClick={onSample} disabled={busy}>
                <GraduationCap size={16} /> Try a sample class, no sign-up
              </button>
            </>
          )}

          {step === "profile" && (
            <>
              <h2 className="ob-title">Tell us about you</h2>
              <p className="ob-sub">This sets up your gradebook and the default language for parent reports.</p>
              <div className="ob-grid">
                <label className="ob-field ob-span-2">
                  <span className="ob-label">Your name</span>
                  <span className="ob-input-wrap">
                    <UserRound size={16} />
                    <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="e.g. Ms. Wanjiru Kamau" autoComplete="name" />
                  </span>
                </label>
                <label className="ob-field">
                  <span className="ob-label">Role</span>
                  <select className="ob-select" value={role} onChange={(e) => setRole(e.target.value)}>
                    {ROLES.map((r) => <option key={r}>{r}</option>)}
                  </select>
                </label>
                <label className="ob-field">
                  <span className="ob-label">School</span>
                  <span className="ob-input-wrap">
                    <School size={16} />
                    <input value={school} onChange={(e) => setSchool(e.target.value)} placeholder="School name" autoComplete="organization" />
                  </span>
                </label>
                <label className="ob-field">
                  <span className="ob-label">Grade / year</span>
                  <input className="ob-input" value={grade} onChange={(e) => setGrade(e.target.value)} placeholder="e.g. Grade 5" />
                </label>
                <label className="ob-field">
                  <span className="ob-label">Subject</span>
                  <select className="ob-select" value={subject} onChange={(e) => setSubject(e.target.value)}>
                    {SUBJECTS.map((s) => <option key={s}>{s}</option>)}
                  </select>
                </label>
                <label className="ob-field ob-span-2">
                  <span className="ob-label">Most parents read reports in</span>
                  <select
                    className="ob-select"
                    value={defaultLanguage}
                    onChange={(e) => {
                      const lang = e.target.value;
                      setDefaultLanguage(lang);
                      setStudents((prev) => prev.map((s) => (s.firstName ? s : { ...s, parentLanguage: lang })));
                    }}
                  >
                    {LANGUAGES.map((l) => <option key={l}>{l}</option>)}
                  </select>
                </label>
              </div>
              <div className="ob-actions">
                <span />
                <button className="ob-btn ob-btn-primary" disabled={!profileValid} onClick={() => { setError(null); setStep("class"); }}>
                  Continue <ArrowRight size={16} />
                </button>
              </div>
            </>
          )}

          {step === "class" && (
            <>
              <h2 className="ob-title">Add your class</h2>
              <p className="ob-sub">Add each student and the language their parents read. You can paste a list from a spreadsheet.</p>
              <label className="ob-field">
                <span className="ob-label">Class name</span>
                <input className="ob-input" value={className} onChange={(e) => setClassName(e.target.value)} placeholder={`${grade || "Grade 5"} ${subject} — Room 3`} />
              </label>

              <div className="ob-roster-head">
                <span className="ob-label"><Users size={14} /> Students ({validStudents.length})</span>
                <button className="ob-link" onClick={() => setPasteOpen((v) => !v)}>
                  {pasteOpen ? "Type them instead" : "Paste a list"}
                </button>
              </div>

              {pasteOpen ? (
                <div className="ob-paste">
                  <textarea
                    className="ob-textarea"
                    rows={6}
                    value={pasteText}
                    onChange={(e) => setPasteText(e.target.value)}
                    placeholder={"One student per line:\nAmina Hassan, Arabic\nMateo Rivera, Spanish\nJuma Ochieng"}
                  />
                  <button className="ob-btn ob-btn-secondary" onClick={applyPaste} disabled={!pasteText.trim()}>
                    <Plus size={16} /> Add these students
                  </button>
                </div>
              ) : (
                <div className="ob-roster">
                  {students.map((s, i) => (
                    <div className="ob-roster-row" key={i}>
                      <input className="ob-input" value={s.firstName} onChange={(e) => setStudent(i, { firstName: e.target.value })} placeholder="First name" aria-label={`Student ${i + 1} first name`} />
                      <input className="ob-input" value={s.lastName} onChange={(e) => setStudent(i, { lastName: e.target.value })} placeholder="Last name" aria-label={`Student ${i + 1} last name`} />
                      <select className="ob-select" value={s.parentLanguage} onChange={(e) => setStudent(i, { parentLanguage: e.target.value })} aria-label={`Student ${i + 1} parent language`}>
                        {LANGUAGES.map((l) => <option key={l}>{l}</option>)}
                      </select>
                      <button
                        className="ob-icon-btn"
                        onClick={() => setStudents((prev) => (prev.length > 1 ? prev.filter((_, idx) => idx !== i) : [{ firstName: "", lastName: "", parentLanguage: defaultLanguage }]))}
                        aria-label={`Remove student ${i + 1}`}
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  ))}
                  <button className="ob-btn ob-btn-secondary" onClick={() => setStudents((prev) => [...prev, { firstName: "", lastName: "", parentLanguage: defaultLanguage }])}>
                    <Plus size={16} /> Add student
                  </button>
                </div>
              )}

              <div className="ob-actions">
                <button className="ob-btn ob-btn-ghost" onClick={() => setStep("profile")} disabled={busy}>
                  <ArrowLeft size={16} /> Back
                </button>
                <button className="ob-btn ob-btn-primary" onClick={onFinishClass} disabled={busy || validStudents.length === 0}>
                  {busy ? <Loader2 size={16} className="spin" /> : <Check size={16} />}
                  Save class
                </button>
              </div>
            </>
          )}

          {step === "done" && saved && (
            <>
              <div className="ob-done-icon"><Check size={26} /></div>
              <h2 className="ob-title">Your class is ready</h2>
              <p className="ob-sub">
                {saved.profile.className} · {saved.students.length} student{saved.students.length === 1 ? "" : "s"}
              </p>
              <ul className="ob-summary">
                <li><Database size={16} /> Saved in Cloud Firestore, available offline and on your phone</li>
                <li><Cpu size={16} /> Worksheets are graded on your device when Gemini Nano is available</li>
                <li><Languages size={16} /> Parent reports default to {saved.profile.defaultParentLanguage}</li>
              </ul>
              <button className="ob-btn ob-btn-primary" onClick={() => onFinished(saved)}>
                Open my class <ArrowRight size={16} />
              </button>
            </>
          )}
        </section>
      </main>
    </div>
  );
}
