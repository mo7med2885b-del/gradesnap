import { useEffect, useMemo, useRef, useState } from "react";
import { InferenceMode } from "firebase/ai";
import { doc, getDoc, serverTimestamp, setDoc } from "firebase/firestore";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  BookOpen,
  CheckCircle2,
  Cloud,
  Copy,
  Cpu,
  Download,
  FileCheck2,
  FileText,
  GraduationCap,
  Languages,
  LayoutDashboard,
  Loader2,
  LogOut,
  Plus,
  Printer,
  Share2,
  ShieldCheck,
  Trash2,
  TrendingUp,
  Upload,
  Users,
  Volume2,
  XCircle,
} from "lucide-react";
import {
  ensureGuestAuth,
  getFirebaseServices,
  isFirebaseConfigured,
  loadRuntimeConfig,
  type RuntimeConfig,
} from "./firebase";
import {
  checkChromeNanoStatus,
  downloadChromeNano,
  generateClassSummary,
  generateParentReportAndTranslate,
  gradeEssayOrOpenEndedPhoto,
  gradeWorksheetPhoto,
  synthesizeVoiceNote,
  type AnswerKeyQuestion,
  type ClassSummaryPayload,
  type EssayGradeResult,
  type GradeResult,
} from "./hybridAi";
import sampleData from "../../shared/sample-class/sample-assignment.json";
import type { TeacherClass } from "./onboarding/teacherProfile";

type TabId = "overview" | "students" | "grade" | "reports" | "summary";

interface StudentRecord {
  id: string;
  firstName: string;
  lastName: string;
  parentLanguage: string;
  quizHistory: Array<{ label: string; pct: number }>;
  skillScores: Record<string, number>;
  recentMistakes: Array<{ id: string; skillCode: string; expected: string; got: string }>;
  lastEngine?: "on-device" | "cloud";
}

interface SharedReportDoc {
  firstName: string;
  translatedText: string;
  audioDataUrl?: string;
  language: string;
}

const LANGUAGES = ["Arabic", "French", "Swahili", "Hindi", "Spanish", "English"];

const INITIAL_STUDENTS: StudentRecord[] = sampleData.students.map((s, idx) => {
  const base = [80, 60, 90, 50, 85, 70, 95, 65, 75, 55][idx] ?? 75;
  return {
    ...s,
    quizHistory: [
      { label: "Wk 1", pct: Math.max(35, base - 15) },
      { label: "Wk 2", pct: Math.max(40, base - 5) },
      { label: "Wk 3", pct: base },
      { label: "Quiz 1", pct: Math.min(100, base + (idx % 2 === 0 ? 5 : -5)) },
    ],
    skillScores: {
      "M5.MUL": Math.min(100, base + 12),
      "M5.DIV": Math.min(100, base + 4),
      "M5.FRC": Math.max(30, base - 18),
      "M5.DEC": Math.max(40, base - 8),
    },
    recentMistakes:
      base < 85
        ? [
            { id: "7", skillCode: "M5.FRC", expected: "3/4", got: "2/6" },
            { id: "10", skillCode: "M5.DEC", expected: "3.5", got: "3.1" },
          ]
        : [{ id: "8", skillCode: "M5.FRC", expected: "1/2", got: "3/6" }],
  };
});

interface AppProps {
  /** The signed-in teacher's saved class. Without it the app shows the built-in sample class. */
  classData?: TeacherClass;
  onSignOut?: () => void;
}

function rosterToStudents(data?: TeacherClass): StudentRecord[] {
  if (!data || data.students.length === 0) return INITIAL_STUDENTS;
  // A new class starts with no history: graphs fill in as worksheets are graded.
  return data.students.map((s) => ({
    ...s,
    quizHistory: [],
    skillScores: {},
    recentMistakes: [],
  }));
}

export default function App({ classData, onSignOut }: AppProps = {}) {
  const sharedToken = new URLSearchParams(window.location.search).get("report");
  const [sharedReport, setSharedReport] = useState<SharedReportDoc | null>(null);
  const [sharedLoading, setSharedLoading] = useState(Boolean(sharedToken));

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [tab, setTab] = useState<TabId>("overview");
  const [initialStudents] = useState(() => rosterToStudents(classData));
  const [students, setStudents] = useState<StudentRecord[]>(initialStudents);
  const [selectedStudentId, setSelectedStudentId] = useState<string>(initialStudents[0].id);

  const [nanoState, setNanoState] = useState<string>("checking");
  const [nanoLabel, setNanoLabel] = useState("Checking Chrome Nano...");
  const [downloadingNano, setDownloadingNano] = useState(false);

  const [runtimeCfg, setRuntimeCfg] = useState<RuntimeConfig | null>(null);
  const [gradeKind, setGradeKind] = useState<"quiz" | "essay">("quiz");
  const [answerKey, setAnswerKey] = useState<AnswerKeyQuestion[]>(sampleData.assignment.questions);
  const [showKeyEditor, setShowKeyEditor] = useState(false);
  const [essayRubric, setEssayRubric] = useState("");
  const [mode, setMode] = useState<InferenceMode>(InferenceMode.PREFER_ON_DEVICE);
  const [grading, setGrading] = useState(false);
  const [gradeResult, setGradeResult] = useState<GradeResult | null>(null);
  const [essayResult, setEssayResult] = useState<EssayGradeResult | null>(null);
  const [onDeviceCount, setOnDeviceCount] = useState(0);
  const [cloudCount, setCloudCount] = useState(0);
  const [reportsCount, setReportsCount] = useState(0);

  const [lang, setLang] = useState(initialStudents[0].parentLanguage);
  const [reportBusy, setReportBusy] = useState(false);
  const [translatedReport, setTranslatedReport] = useState<string | null>(null);
  const [reportMeta, setReportMeta] = useState<string | null>(null);

  const [ttsBusy, setTtsBusy] = useState(false);
  const [audioDataUrl, setAudioDataUrl] = useState<string | null>(null);
  const [ttsMeta, setTtsMeta] = useState<string | null>(null);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [copiedShare, setCopiedShare] = useState(false);

  const [summaryBusy, setSummaryBusy] = useState(false);
  const [classSummary, setClassSummary] = useState<ClassSummaryPayload | null>(null);
  const [summaryMeta, setSummaryMeta] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);

  const selectedStudent = useMemo(
    () => students.find((s) => s.id === selectedStudentId) ?? students[0],
    [students, selectedStudentId]
  );

  const classStats = useMemo(() => {
    const latestPcts = students.map((s) => s.quizHistory[s.quizHistory.length - 1]?.pct ?? 0);
    const avg = Math.round(latestPcts.reduce((a, b) => a + b, 0) / Math.max(1, latestPcts.length));
    const skillCodes = Object.keys(sampleData.assignment.skills);
    const skillAvgs = skillCodes.map((code) => {
      const sum = students.reduce((acc, s) => acc + (s.skillScores[code] ?? 0), 0);
      return {
        code,
        desc: sampleData.assignment.skills[code as keyof typeof sampleData.assignment.skills],
        pct: Math.round(sum / Math.max(1, students.length)),
      };
    });
    const needingHelp = students.filter((s) => (s.quizHistory[s.quizHistory.length - 1]?.pct ?? 100) < 70);
    return { avg, skillAvgs, needingHelp };
  }, [students]);

  useEffect(() => {
    if (sharedToken && isFirebaseConfigured) {
      const { db } = getFirebaseServices();
      void getDoc(doc(db, "sharedReports", sharedToken))
        .then((snap) => {
          if (snap.exists()) setSharedReport(snap.data() as SharedReportDoc);
          else setError("Shared parent report link not found or expired.");
        })
        .catch((err) => setError(String(err)))
        .finally(() => setSharedLoading(false));
      return;
    }

    void checkChromeNanoStatus().then(({ state, label }) => {
      setNanoState(state);
      setNanoLabel(label);
    });
    if (isFirebaseConfigured) {
      void loadRuntimeConfig().then((cfg) => {
        setRuntimeCfg(cfg);
        if (cfg.gradingInferenceMode === "ONLY_IN_CLOUD") {
          setMode(InferenceMode.ONLY_IN_CLOUD);
        }
      });
    }
  }, [sharedToken]);

  // Public Parent Share Link View (no sign-in required)
  if (sharedToken) {
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
        <div className="mist-backdrop" />
        <div className="card" style={{ maxWidth: 560, width: "100%" }}>
          <div className="brand">
            <div className="brand-mark"><GraduationCap size={18} /></div>
            <div>
              <h1 className="brand-title">GradeSnap Parent Report</h1>
              <p className="brand-sub">{sampleData.classInfo.name}</p>
            </div>
          </div>
          {sharedLoading && <p className="card-desc">Loading report...</p>}
          {error && <div className="alert-error"><AlertCircle size={16} />{error}</div>}
          {sharedReport && (
            <>
              <div className="controls">
                <span className="pill pill-local">{sharedReport.firstName}</span>
                <span className="pill pill-cloud"><Languages size={13} /> {sharedReport.language}</span>
              </div>
              <div className="report-box">{sharedReport.translatedText}</div>
              {sharedReport.audioDataUrl && (
                <audio controls src={sharedReport.audioDataUrl} style={{ width: "100%" }} />
              )}
            </>
          )}
        </div>
      </div>
    );
  }

  function selectStudent(student: StudentRecord) {
    setSelectedStudentId(student.id);
    setLang(student.parentLanguage);
    setTranslatedReport(null);
    setAudioDataUrl(null);
    setReportMeta(null);
    setTtsMeta(null);
    setShareUrl(null);
  }

  async function onDownloadNano() {
    setDownloadingNano(true);
    setError(null);
    try {
      const msg = await downloadChromeNano((pct) => setNanoLabel(`Downloading Nano (${pct}%)`));
      setNanoLabel(msg);
      const next = await checkChromeNanoStatus();
      setNanoState(next.state);
      setNanoLabel(next.label);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloadingNano(false);
    }
  }

  async function runGradingOnFile(file: File) {
    setGrading(true);
    setError(null);
    setGradeResult(null);
    setEssayResult(null);
    try {
      await ensureGuestAuth();
      if (gradeKind === "essay") {
        const res = await gradeEssayOrOpenEndedPhoto(file, essayRubric);
        setEssayResult(res);
        setCloudCount((c) => c + 1);
        const matched =
          students.find(
            (s) => res.studentName && res.studentName.toLowerCase().includes(s.firstName.toLowerCase())
          ) ?? selectedStudent;
        const pct = Math.round((res.score / res.maxScore) * 100);
        setStudents((prev) =>
          prev.map((s) =>
            s.id === matched.id
              ? {
                  ...s,
                  lastEngine: "cloud",
                  recentMistakes: res.improvements.map((imp, idx) => ({
                    id: `E${idx + 1}`,
                    skillCode: res.detectedTopic.slice(0, 12) || "ESSAY",
                    expected: imp,
                    got: "Needs revision",
                  })),
                  quizHistory: [...s.quizHistory.slice(-3), { label: "Essay", pct }],
                }
              : s
          )
        );
        setSelectedStudentId(matched.id);
      } else {
        const res = await gradeWorksheetPhoto(file, mode, answerKey);
        setGradeResult(res);
        if (res.engine === "on-device") setOnDeviceCount((c) => c + 1);
        else setCloudCount((c) => c + 1);

        const matched =
          students.find(
            (s) =>
              res.payload.studentName &&
              res.payload.studentName.toLowerCase().includes(s.firstName.toLowerCase())
          ) ?? selectedStudent;
        const pct = Math.round((res.score / Math.max(1, res.maxScore)) * 100);
        const wrong = res.payload.answers
          .filter((a) => !a.correct)
          .map((a) => {
            const q = answerKey.find((item) => item.id === a.id);
            return {
              id: a.id,
              skillCode: q?.skillCode || "GEN",
              expected: q?.correctAnswer || "",
              got: a.studentAnswer,
            };
          });

        setStudents((prev) =>
          prev.map((s) =>
            s.id === matched.id
              ? {
                  ...s,
                  lastEngine: res.engine,
                  recentMistakes: wrong,
                  quizHistory: [...s.quizHistory.slice(-3), { label: "Now", pct }],
                }
              : s
          )
        );
        setSelectedStudentId(matched.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setGrading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function onFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    await runGradingOnFile(file);
  }

  async function onTrySampleWorksheet(student: StudentRecord) {
    try {
      const fname = `sample-${student.id}-${student.firstName.toLowerCase()}.jpg`;
      const resp = await fetch(`/samples/${fname}`);
      if (!resp.ok) throw new Error(`Sample worksheet ${fname} not found`);
      const blob = await resp.blob();
      const file = new File([blob], fname, { type: "image/jpeg" });
      await runGradingOnFile(file);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function onRunReport() {
    setReportBusy(true);
    setError(null);
    setAudioDataUrl(null);
    setTtsMeta(null);
    setShareUrl(null);
    try {
      await ensureGuestAuth();
      const latestPct = selectedStudent.quizHistory[selectedStudent.quizHistory.length - 1]?.pct ?? 75;
      const res = await generateParentReportAndTranslate(
        selectedStudent.firstName,
        lang,
        Math.round(latestPct / 10),
        10,
        selectedStudent.recentMistakes
      );
      setTranslatedReport(res.translatedText);
      setReportMeta(`${res.modelUsed} · ${res.latencyMs} ms`);
      setReportsCount((c) => c + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setReportBusy(false);
    }
  }

  async function onRunTtsAndShare() {
    if (!translatedReport) return;
    setTtsBusy(true);
    setError(null);
    try {
      const uid = await ensureGuestAuth();
      const tts = await synthesizeVoiceNote(translatedReport, lang);
      setAudioDataUrl(tts.audioDataUrl);
      const { db } = getFirebaseServices();
      const token = `${selectedStudent.id}-${Date.now().toString(36)}`;
      await setDoc(doc(db, "sharedReports", token), {
        ownerUid: uid,
        firstName: selectedStudent.firstName,
        translatedText: translatedReport,
        audioDataUrl: tts.byteLength < 850_000 ? tts.audioDataUrl : "",
        language: lang,
        createdAt: serverTimestamp(),
      });
      setShareUrl(`${window.location.origin}/?report=${token}`);
      setTtsMeta(
        `${tts.modelUsed} · ${tts.latencyMs} ms · ${Math.round(tts.byteLength / 1024)} KB (Firestore inline)`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTtsBusy(false);
    }
  }

  async function onRunClassSummary() {
    setSummaryBusy(true);
    setError(null);
    try {
      await ensureGuestAuth();
      const payload = students.map((s) => ({
        name: `${s.firstName} ${s.lastName}`,
        latestPct: s.quizHistory[s.quizHistory.length - 1]?.pct ?? 0,
        mistakes: s.recentMistakes,
      }));
      const res = await generateClassSummary(payload);
      setClassSummary(res.summary);
      setSummaryMeta(`${res.modelUsed} · ${res.latencyMs} ms · Cloud ONLY_IN_CLOUD`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSummaryBusy(false);
    }
  }

  const pageTitles: Record<TabId, string> = {
    overview: "Class Overview",
    students: "Students & Learning Graphs",
    grade: "Hybrid Worksheet & Essay Grading",
    reports: "Parent Reports & Voice Notes",
    summary: "AI Class Summary & Reteach Plan",
  };

  return (
    <div className="workspace-shell">
      <div className="mist-backdrop" />

      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark"><GraduationCap size={19} /></div>
          <div>
            <h1 className="brand-title">GradeSnap</h1>
            <p className="brand-sub">Hybrid AI Teacher Desk</p>
          </div>
        </div>

        <div className="class-switcher">
          <div className="class-switcher-label">Active Class</div>
          <div className="class-switcher-name">{classData?.profile.className ?? sampleData.classInfo.name}</div>
          <div className="card-desc" style={{ fontSize: 11.5 }}>
            {classData ? `${classData.profile.displayName} · ${classData.profile.school}` : `Sample class · ${sampleData.assignment.title}`}
          </div>
        </div>

        <button className="btn btn-primary" style={{ width: "100%" }} onClick={() => setTab("grade")}>
          <Plus size={15} /> Grade Worksheet
        </button>

        <nav className="side-nav" aria-label="Workspace navigation">
          <button className={`side-item ${tab === "overview" ? "active" : ""}`} onClick={() => setTab("overview")}>
            <span className="side-item-left"><LayoutDashboard size={16} /> Overview</span>
          </button>
          <button className={`side-item ${tab === "students" ? "active" : ""}`} onClick={() => setTab("students")}>
            <span className="side-item-left"><Users size={16} /> Students &amp; Graphs</span>
            <span className="side-badge">{students.length}</span>
          </button>
          <button className={`side-item ${tab === "grade" ? "active" : ""}`} onClick={() => setTab("grade")}>
            <span className="side-item-left"><FileCheck2 size={16} /> Grade Papers</span>
            <span className="side-badge">{onDeviceCount + cloudCount}</span>
          </button>
          <button className={`side-item ${tab === "reports" ? "active" : ""}`} onClick={() => setTab("reports")}>
            <span className="side-item-left"><Languages size={16} /> Parent Reports</span>
            <span className="side-badge">{reportsCount}</span>
          </button>
          <button className={`side-item ${tab === "summary" ? "active" : ""}`} onClick={() => setTab("summary")}>
            <span className="side-item-left"><BookOpen size={16} /> Class Summary</span>
          </button>
          <a className="side-item" href="/worksheet-template.html" target="_blank" rel="noreferrer">
            <span className="side-item-left"><Printer size={16} /> Print Worksheet</span>
          </a>
        </nav>

        <div className="sidebar-footer">
          <span className={`pill ${nanoState === "available" ? "pill-local" : "pill-cloud"}`}>
            {nanoState === "available" ? <Cpu size={13} /> : <Cloud size={13} />}
            {nanoLabel}
          </span>
          {nanoState === "downloadable" && (
            <button className="btn btn-emerald" style={{ width: "100%", height: 34 }} onClick={onDownloadNano} disabled={downloadingNano}>
              {downloadingNano ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
              Download Chrome Nano
            </button>
          )}
          <span className="pill">
            <ShieldCheck size={13} /> App Check · {cloudCount}/{runtimeCfg?.dailyCloudGradingCap ?? 30} cloud
          </span>
          {onSignOut && (
            <button className="btn btn-secondary" style={{ width: "100%", height: 34 }} onClick={onSignOut}>
              <LogOut size={14} /> {classData ? "Sign out" : "Leave sample class"}
            </button>
          )}
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <h2 className="page-heading">{pageTitles[tab]}</h2>
          <div className="status-bar">
            <span className="pill pill-local"><Cpu size={13} /> On-device: {onDeviceCount} ($0)</span>
            <span className="pill pill-cloud"><Cloud size={13} /> {runtimeCfg?.cloudModel ?? "gemini-3.5-flash-lite"}</span>
          </div>
        </header>

        <main className="container">
          {error && (
            <div className="alert-error">
              <AlertCircle size={18} style={{ flexShrink: 0, marginTop: 1 }} />
              <div><strong>Request failed:</strong> {error}</div>
            </div>
          )}

          {tab === "overview" && (
            <>
              <section className="hero-card">
                <div>
                  <span className="hero-eyebrow"><Cpu size={13} /> Firebase AI Logic · Hybrid On-Device + Cloud</span>
                  <h2 className="hero-title">Grade handwritten papers privately on-device. Send voice reports in every parent&apos;s language.</h2>
                  <p className="card-desc" style={{ marginBottom: 16 }}>
                    Works offline on Nano devices ($0, zero photos uploaded) and falls back seamlessly to Cloud Gemini for non-Nano devices, essays, and multilingual parent voice notes.
                  </p>
                  <div className="controls">
                    <button className="btn btn-primary" onClick={() => setTab("grade")}>
                      <Upload size={15} /> Grade Worksheet
                    </button>
                    <button className="btn btn-secondary" onClick={() => setTab("summary")}>
                      <BookOpen size={15} /> Run Class Summary
                    </button>
                  </div>
                </div>
                <img className="hero-img" src="/onboarding-art.jpg" alt="A phone scanning a handwritten worksheet next to a laptop showing class charts" />
              </section>

              <section className="stats-strip">
                <div className="stat-card emerald">
                  <div className="stat-icon"><Cpu size={18} /></div>
                  <div>
                    <div className="stat-label">Graded On-Device ($0)</div>
                    <div className="stat-value">{onDeviceCount} pages</div>
                  </div>
                </div>
                <div className="stat-card steel">
                  <div className="stat-icon"><TrendingUp size={18} /></div>
                  <div>
                    <div className="stat-label">Class Average</div>
                    <div className="stat-value">{classStats.avg}%</div>
                  </div>
                </div>
                <div className="stat-card ink">
                  <div className="stat-icon"><Users size={18} /></div>
                  <div>
                    <div className="stat-label">Students Tracked</div>
                    <div className="stat-value">{students.length} profiles</div>
                  </div>
                </div>
                <div className="stat-card emerald">
                  <div className="stat-icon"><Volume2 size={18} /></div>
                  <div>
                    <div className="stat-label">Parent Voice Reports</div>
                    <div className="stat-value">{reportsCount} sent</div>
                  </div>
                </div>
              </section>

              <div className="grid-2">
                <section className="card">
                  <div className="card-header">
                    <div className="card-title-row">
                      <BarChart3 size={18} color="#0d7a5f" />
                      <h3 className="card-title">Curriculum Skill Mastery</h3>
                    </div>
                    <span className="pill">4 Skills</span>
                  </div>
                  <div className="seg-bar">
                    {classStats.skillAvgs.map((sk, i) => {
                      const colors = ["#0d7a5f", "#1f5685", "#111827", "#3b7a9e"];
                      return (
                        <div key={sk.code} className="seg-piece" style={{ width: `${Math.max(18, sk.pct / 3)}%`, background: colors[i % colors.length] }}>
                          {sk.code}
                        </div>
                      );
                    })}
                  </div>
                  {classStats.skillAvgs.map((sk, i) => {
                    const colors = ["#0d7a5f", "#1f5685", "#111827", "#3b7a9e"];
                    return (
                      <div key={sk.code} className="skill-row">
                        <div className="skill-top">
                          <span>{sk.code} — {sk.desc}</span>
                          <span>{sk.pct}%</span>
                        </div>
                        <div className="skill-track">
                          <div className="skill-fill" style={{ width: `${sk.pct}%`, background: colors[i % colors.length] }} />
                        </div>
                      </div>
                    );
                  })}
                </section>

                <section className="card">
                  <div className="card-header">
                    <div className="card-title-row">
                      <AlertTriangle size={18} color="#8a4b08" />
                      <h3 className="card-title">Attention Required ({classStats.needingHelp.length})</h3>
                    </div>
                    <button className="btn btn-secondary" onClick={() => setTab("students")}>
                      All Students <ArrowRight size={14} />
                    </button>
                  </div>
                  <p className="card-desc">Students scoring under 70% — click to open their learning graph and send a parent voice note.</p>
                  <div className="roster-list">
                    {classStats.needingHelp.map((s) => {
                      const pct = s.quizHistory[s.quizHistory.length - 1]?.pct ?? 0;
                      return (
                        <button key={s.id} className="student-item" onClick={() => { selectStudent(s); setTab("students"); }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                            <div className="avatar">{s.firstName[0]}{s.lastName[0]}</div>
                            <div>
                              <div style={{ fontWeight: 700, fontSize: 13.5 }}>{s.firstName} {s.lastName}</div>
                              <div className="card-desc" style={{ fontSize: 12 }}>Parent: {s.parentLanguage}</div>
                            </div>
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                            <div className="sparkline">
                              {s.quizHistory.map((pt, idx) => (
                                <span key={idx} className="spark-bar" style={{ height: `${Math.max(25, pt.pct)}%` }} />
                              ))}
                            </div>
                            <span className="pill pill-warn">{pct}%</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              </div>
            </>
          )}

          {tab === "students" && (
            <section className="students-layout">
              <div className="card">
                <div className="card-header">
                  <h3 className="card-title">Class Roster</h3>
                  <span className="pill">{students.length} students</span>
                </div>
                <div className="roster-list">
                  {students.map((s) => {
                    const pct = s.quizHistory[s.quizHistory.length - 1]?.pct ?? 0;
                    return (
                      <button key={s.id} className={`student-item ${s.id === selectedStudent.id ? "active" : ""}`} onClick={() => selectStudent(s)}>
                        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                          <div className="avatar">{s.firstName[0]}{s.lastName[0]}</div>
                          <div>
                            <div style={{ fontWeight: 700, fontSize: 13.5 }}>{s.firstName} {s.lastName}</div>
                            <div className="card-desc" style={{ fontSize: 12 }}>{s.parentLanguage}</div>
                          </div>
                        </div>
                        <span className={`pill ${pct >= 75 ? "pill-local" : "pill-warn"}`}>{pct}%</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="card">
                <div className="card-header">
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <div className="avatar" style={{ width: 42, height: 42, fontSize: 14 }}>
                      {selectedStudent.firstName[0]}{selectedStudent.lastName[0]}
                    </div>
                    <div>
                      <h2 className="card-title">{selectedStudent.firstName} {selectedStudent.lastName}</h2>
                      <p className="card-desc">Parent language: {selectedStudent.parentLanguage} · {sampleData.classInfo.name}</p>
                    </div>
                  </div>
                  <div className="controls">
                    <button className="btn btn-secondary" onClick={() => setTab("grade")}>
                      <Upload size={14} /> Grade Paper
                    </button>
                    <button className="btn btn-emerald" onClick={() => setTab("reports")}>
                      <Volume2 size={14} /> Parent Voice Report
                    </button>
                  </div>
                </div>

                <div className="bar-chart-card">
                  <div className="card-header">
                    <span style={{ fontWeight: 700, fontSize: 13.5 }}>Learning Progress Over Time</span>
                    <span className="pill">Last 4 Assessments</span>
                  </div>
                  <div className="bar-chart">
                    {selectedStudent.quizHistory.map((pt) => (
                      <div key={pt.label} className="bar-col">
                        <span className="bar-val">{pt.pct}%</span>
                        <div className="bar-track">
                          <div className="bar-fill" style={{ height: `${pt.pct}%` }} />
                        </div>
                        <span className="bar-lbl">{pt.label}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <h3 className="card-title" style={{ fontSize: 14.5 }}>Skill Mastery &amp; Problem Areas</h3>
                {Object.entries(selectedStudent.skillScores).map(([code, pct]) => (
                  <div key={code} className="skill-row">
                    <div className="skill-top">
                      <span><strong>{code}</strong> — {sampleData.assignment.skills[code as keyof typeof sampleData.assignment.skills]}</span>
                      <span style={{ color: pct < 65 ? "#8a4b08" : "#0d7a5f" }}>{pct}%</span>
                    </div>
                    <div className="skill-track">
                      <div className="skill-fill" style={{ width: `${pct}%`, background: pct < 65 ? "#b45309" : "#0d7a5f" }} />
                    </div>
                  </div>
                ))}

                <h3 className="card-title" style={{ fontSize: 14.5 }}>Recent Mistakes to Practice</h3>
                <div className="answers-list">
                  {selectedStudent.recentMistakes.length === 0 ? (
                    <p className="card-desc">No mistakes recorded on latest worksheet.</p>
                  ) : (
                    selectedStudent.recentMistakes.map((m) => (
                      <div key={m.id} className="answer-row low-conf">
                        <span><strong>Q{m.id} ({m.skillCode})</strong> · Wrote <strong>{m.got || "blank"}</strong> (expected {m.expected})</span>
                        <AlertTriangle size={16} color="#8a4b08" />
                      </div>
                    ))
                  )}
                </div>
              </div>
            </section>
          )}

          {tab === "grade" && (
            <section className="card">
              <div className="card-header">
                <div className="card-title-row">
                  {gradeKind === "quiz" ? <FileCheck2 size={18} color="#0d7a5f" /> : <FileText size={18} color="#1f5685" />}
                  <h2 className="card-title">Hybrid Worksheet &amp; Essay Grading</h2>
                </div>
                <div className="nav-pills">
                  <button className={`nav-pill ${gradeKind === "quiz" ? "active" : ""}`} onClick={() => setGradeKind("quiz")}>
                    <Cpu size={14} /> Quiz (On-Device First)
                  </button>
                  <button className={`nav-pill ${gradeKind === "essay" ? "active" : ""}`} onClick={() => setGradeKind("essay")}>
                    <Cloud size={14} /> Essay / Open-Ended (Cloud)
                  </button>
                </div>
              </div>

              <div className="controls">
                <select
                  className="select"
                  value={selectedStudent.id}
                  onChange={(e) => {
                    const found = students.find((s) => s.id === e.target.value);
                    if (found) selectStudent(found);
                  }}
                >
                  {students.map((s) => (
                    <option key={s.id} value={s.id}>{s.firstName} {s.lastName}</option>
                  ))}
                </select>
                {gradeKind === "quiz" && (
                  <>
                    <select className="select" value={mode} onChange={(e) => setMode(e.target.value as InferenceMode)}>
                      <option value={InferenceMode.PREFER_ON_DEVICE}>Prefer On-Device (Hybrid)</option>
                      <option value={InferenceMode.ONLY_IN_CLOUD}>Cloud Only (Fallback)</option>
                    </select>
                    <button className="btn btn-secondary" onClick={() => setShowKeyEditor((v) => !v)}>
                      {showKeyEditor ? "Hide Key" : `Edit Key (${answerKey.length})`}
                    </button>
                    <button className="btn btn-emerald" onClick={() => void onTrySampleWorksheet(selectedStudent)} disabled={grading || !isFirebaseConfigured}>
                      <FileText size={14} /> Try {selectedStudent.firstName}&apos;s Sample Sheet
                    </button>
                  </>
                )}
              </div>

              {gradeKind === "quiz" && showKeyEditor && (
                <div style={{ background: "var(--surface-muted)", border: "1px solid var(--border)", borderRadius: 12, padding: 14, display: "flex", flexDirection: "column", gap: 8 }}>
                  <div className="card-header">
                    <strong style={{ fontSize: 13 }}>Dynamic Answer Key</strong>
                    <button
                      className="btn btn-secondary"
                      onClick={() => setAnswerKey((prev) => [...prev, { id: String(prev.length + 1), prompt: "", correctAnswer: "", points: 1, skillCode: "CUSTOM" }])}
                    >
                      <Plus size={14} /> Add Question
                    </button>
                  </div>
                  {answerKey.map((q, idx) => (
                    <div key={q.id + "-" + idx} style={{ display: "grid", gridTemplateColumns: "52px 1fr 130px 96px 36px", gap: 8, alignItems: "center" }}>
                      <input className="select" value={q.id} onChange={(e) => setAnswerKey((p) => p.map((it, i) => (i === idx ? { ...it, id: e.target.value } : it)))} />
                      <input className="select" value={q.prompt} onChange={(e) => setAnswerKey((p) => p.map((it, i) => (i === idx ? { ...it, prompt: e.target.value } : it)))} placeholder="Prompt" />
                      <input className="select" value={q.correctAnswer} onChange={(e) => setAnswerKey((p) => p.map((it, i) => (i === idx ? { ...it, correctAnswer: e.target.value } : it)))} placeholder="Answer" />
                      <input className="select" value={q.skillCode} onChange={(e) => setAnswerKey((p) => p.map((it, i) => (i === idx ? { ...it, skillCode: e.target.value } : it)))} placeholder="Skill" />
                      <button className="btn btn-secondary" style={{ padding: 0, width: 36, height: 36 }} onClick={() => setAnswerKey((p) => p.filter((_, i) => i !== idx))} aria-label="Remove">
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {gradeKind === "essay" && (
                <input
                  className="select"
                  style={{ width: "100%", height: 42 }}
                  value={essayRubric}
                  onChange={(e) => setEssayRubric(e.target.value)}
                  placeholder="Optional topic or rubric (e.g., Grade 5 essay on water cycle). Leave blank to auto-detect."
                />
              )}

              <input ref={fileInputRef} type="file" accept="image/*" onChange={onFileChange} style={{ display: "none" }} />
              <div className="upload-zone" onClick={() => !grading && isFirebaseConfigured && fileInputRef.current?.click()}>
                {grading ? (
                  <>
                    <Loader2 size={24} className="spin" color="#0d7a5f" />
                    <strong>{gradeKind === "essay" ? "Analyzing open-ended work in Cloud..." : "Grading worksheet..."}</strong>
                  </>
                ) : (
                  <>
                    <Upload size={24} color="#1f5685" />
                    <strong>{gradeKind === "essay" ? "Upload any handwritten essay or open-ended page" : "Click to upload handwritten worksheet photo"}</strong>
                    <span className="card-desc">
                      {gradeKind === "essay"
                        ? `Cloud Escalation (${runtimeCfg?.cloudModel ?? "gemini-3.5-flash-lite"}) · Full feedback + grammar fixes`
                        : "On-device Gemini Nano first ($0, private) · Automatic Cloud fallback"}
                    </span>
                  </>
                )}
              </div>

              {essayResult && (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <div className="controls" style={{ justifyContent: "space-between" }}>
                    <span className="pill pill-cloud"><Cloud size={14} /> Cloud Escalation · {essayResult.modelUsed} · {essayResult.latencyMs} ms</span>
                    <strong>{essayResult.studentName || selectedStudent.firstName} · {essayResult.detectedTopic} · {essayResult.score}/{essayResult.maxScore}</strong>
                  </div>
                  <div className="report-box">{essayResult.summary}</div>
                  <div className="grid-2">
                    <div className="stat-card emerald" style={{ gap: 6 }}>
                      <strong style={{ fontSize: 13.5 }}>Strengths</strong>
                      {essayResult.strengths.map((s, i) => (
                        <div key={i} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                          <CheckCircle2 size={14} color="#0d7a5f" /> {s}
                        </div>
                      ))}
                    </div>
                    <div className="stat-card steel" style={{ gap: 6 }}>
                      <strong style={{ fontSize: 13.5 }}>Areas to Improve</strong>
                      {essayResult.improvements.map((s, i) => (
                        <div key={i} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                          <AlertTriangle size={14} color="#8a4b08" /> {s}
                        </div>
                      ))}
                    </div>
                  </div>
                  {essayResult.grammarFixes.length > 0 && (
                    <div className="answers-list">
                      {essayResult.grammarFixes.map((g, i) => (
                        <div key={i} className="answer-row">
                          <span><strong>Original:</strong> {g.original}</span>
                          <span style={{ color: "#0d7a5f", fontWeight: 600 }}>Suggestion: {g.suggestion}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {gradeResult && (
                <>
                  <div className="controls" style={{ justifyContent: "space-between" }}>
                    <span className={`pill ${gradeResult.engine === "on-device" ? "pill-local" : "pill-cloud"}`}>
                      {gradeResult.engine === "on-device" ? <Cpu size={14} /> : <Cloud size={14} />}
                      {gradeResult.engine === "on-device"
                        ? `On-device · ${gradeResult.modelUsed} · $0 · 0 MB`
                        : `Cloud · ${gradeResult.modelUsed}`}
                      {" · "}{gradeResult.latencyMs} ms
                    </span>
                    <strong>{gradeResult.payload.studentName || selectedStudent.firstName} · {gradeResult.score}/{gradeResult.maxScore}</strong>
                  </div>
                  <div className="answers-list">
                    {gradeResult.payload.answers.map((a) => {
                      const lowConf = a.confidence !== "high";
                      return (
                        <div key={a.id} className={`answer-row ${lowConf ? "low-conf" : ""}`}>
                          <span><strong>Q{a.id}</strong> · {a.studentAnswer || "Blank"}</span>
                          <span className="answer-meta">
                            {lowConf && <AlertTriangle size={14} color="#8a4b08" />}
                            <span className="card-desc">{a.confidence}</span>
                            {a.correct ? <CheckCircle2 size={16} color="#0d7a5f" /> : <XCircle size={16} color="#dc2626" />}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </section>
          )}

          {tab === "reports" && (
            <section className="hero-card" style={{ gridTemplateColumns: "1.3fr 0.85fr" }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div className="card-header">
                  <div className="card-title-row">
                    <Languages size={18} color="#0d7a5f" />
                    <h2 className="card-title">Parent Report &amp; Voice Note</h2>
                  </div>
                  <span className="pill pill-cloud"><Cloud size={14} /> Cloud Only</span>
                </div>
                <p className="card-desc">
                  Grounded in curriculum skill codes. Translates into the parent&apos;s language, generates a natural TTS voice message, and creates a private share link.
                </p>

                <div className="controls">
                  <select
                    className="select"
                    value={selectedStudent.id}
                    onChange={(e) => {
                      const found = students.find((s) => s.id === e.target.value);
                      if (found) selectStudent(found);
                    }}
                  >
                    {students.map((s) => (
                      <option key={s.id} value={s.id}>{s.firstName} {s.lastName} ({s.parentLanguage})</option>
                    ))}
                  </select>
                  <select className="select" value={lang} onChange={(e) => setLang(e.target.value)}>
                    {LANGUAGES.map((l) => (
                      <option key={l} value={l}>{l}</option>
                    ))}
                  </select>
                  <button className="btn btn-primary" onClick={onRunReport} disabled={reportBusy || !isFirebaseConfigured}>
                    {reportBusy ? <Loader2 size={15} className="spin" /> : <Languages size={15} />}
                    Generate Report
                  </button>
                  <button className="btn btn-emerald" onClick={onRunTtsAndShare} disabled={ttsBusy || !translatedReport}>
                    {ttsBusy ? <Loader2 size={15} className="spin" /> : <Volume2 size={15} />}
                    Voice Note &amp; Share Link
                  </button>
                </div>

                {reportMeta && <span className="pill pill-cloud" style={{ alignSelf: "flex-start" }}><Cloud size={13} /> {reportMeta}</span>}
                {translatedReport && <div className="report-box">{translatedReport}</div>}
                {ttsMeta && <span className="pill pill-local" style={{ alignSelf: "flex-start" }}><Volume2 size={13} /> {ttsMeta}</span>}
                {audioDataUrl && <audio controls src={audioDataUrl} style={{ width: "100%" }} />}

                {shareUrl && (
                  <div className="answer-row" style={{ background: "var(--emerald-soft)", borderColor: "var(--emerald-border)" }}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, overflow: "hidden", textOverflow: "ellipsis" }}>
                      <Share2 size={14} color="#0d7a5f" />
                      <a href={shareUrl} target="_blank" rel="noreferrer" style={{ color: "#0d7a5f", fontWeight: 600 }}>{shareUrl}</a>
                    </span>
                    <button
                      className="btn btn-secondary"
                      style={{ height: 30, padding: "0 10px", fontSize: 12 }}
                      onClick={() => {
                        void navigator.clipboard.writeText(shareUrl);
                        setCopiedShare(true);
                        setTimeout(() => setCopiedShare(false), 1800);
                      }}
                    >
                      <Copy size={13} /> {copiedShare ? "Copied" : "Copy"}
                    </button>
                  </div>
                )}
              </div>

              <img className="hero-img" src="/images/parent-voice-dark.jpg" alt="Parent listening to translated voice report" />
            </section>
          )}

          {tab === "summary" && (
            <section className="card">
              <div className="card-header">
                <div className="card-title-row">
                  <BookOpen size={18} color="#1f5685" />
                  <h2 className="card-title">Cloud Class Summary &amp; Reteach Plan</h2>
                </div>
                <button className="btn btn-primary" onClick={onRunClassSummary} disabled={summaryBusy || !isFirebaseConfigured}>
                  {summaryBusy ? <Loader2 size={15} className="spin" /> : <BarChart3 size={15} />}
                  Analyze Whole Class
                </button>
              </div>
              <p className="card-desc">
                Aggregates all {students.length} students&apos; mistakes in Cloud Gemini (`ONLY_IN_CLOUD`) to pinpoint what to reteach tomorrow.
              </p>

              {summaryMeta && <span className="pill pill-cloud" style={{ alignSelf: "flex-start" }}><Cloud size={13} /> {summaryMeta}</span>}

              {classSummary && (
                <div className="grid-2">
                  <div className="card" style={{ padding: 16 }}>
                    <h3 className="card-title" style={{ fontSize: 14.5 }}>Most Common Mistakes</h3>
                    <div className="answers-list">
                      {classSummary.commonMistakes.map((m, i) => (
                        <div key={i} className="answer-row low-conf">
                          <span><strong>Q{m.questionId}</strong> · {m.pattern}</span>
                          <span className="pill pill-warn">{m.count} students</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                    <div className="stat-card emerald" style={{ gap: 6 }}>
                      <strong style={{ fontSize: 14 }}>Skills to Reteach Next</strong>
                      {classSummary.reteachSkills.map((sk, i) => (
                        <div key={i} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                          <CheckCircle2 size={14} color="#0d7a5f" /> {sk}
                        </div>
                      ))}
                    </div>
                    <div className="stat-card steel" style={{ gap: 6 }}>
                      <strong style={{ fontSize: 14 }}>Students Needing Targeted Support</strong>
                      <div className="controls">
                        {classSummary.studentsNeedingHelp.map((name, i) => (
                          <span key={i} className="pill pill-warn">{name}</span>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
