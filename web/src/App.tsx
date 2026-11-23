import { useEffect, useMemo, useRef, useState } from "react";
import { InferenceMode } from "firebase/ai";
import { doc, serverTimestamp, setDoc } from "firebase/firestore";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  CheckCircle2,
  Cloud,
  Cpu,
  Download,
  FileCheck2,
  FileText,
  GraduationCap,
  Languages,
  LayoutDashboard,
  Loader2,
  MinusCircle,
  Plus,
  Star,
  ShieldCheck,
  Sparkles,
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
  generateParentReportAndTranslate,
  gradeEssayOrOpenEndedPhoto,
  gradeWorksheetPhoto,
  synthesizeVoiceNote,
  type AnswerKeyQuestion,
  type QuestionType,
  type EssayGradeResult,
  type GradeResult,
} from "./hybridAi";
import sampleData from "../../shared/sample-class/sample-assignment.json";

type TabId = "overview" | "students" | "grade" | "reports";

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

export default function App() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [tab, setTab] = useState<TabId>("overview");
  const [students, setStudents] = useState<StudentRecord[]>(INITIAL_STUDENTS);
  const [selectedStudentId, setSelectedStudentId] = useState<string>(INITIAL_STUDENTS[0].id);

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

  const [lang, setLang] = useState(INITIAL_STUDENTS[0].parentLanguage);
  const [reportBusy, setReportBusy] = useState(false);
  const [translatedReport, setTranslatedReport] = useState<string | null>(null);
  const [reportMeta, setReportMeta] = useState<string | null>(null);

  const [ttsBusy, setTtsBusy] = useState(false);
  const [audioDataUrl, setAudioDataUrl] = useState<string | null>(null);
  const [ttsMeta, setTtsMeta] = useState<string | null>(null);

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
  }, []);

  function selectStudent(student: StudentRecord) {
    setSelectedStudentId(student.id);
    setLang(student.parentLanguage);
    setTranslatedReport(null);
    setAudioDataUrl(null);
    setReportMeta(null);
    setTtsMeta(null);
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
          .filter((a) => a.graded !== false && !a.correct)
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

  async function onRunTtsAndSave() {
    if (!translatedReport) return;
    setTtsBusy(true);
    setError(null);
    try {
      const uid = await ensureGuestAuth();
      const tts = await synthesizeVoiceNote(translatedReport, lang);
      setAudioDataUrl(tts.audioDataUrl);
      const { db } = getFirebaseServices();
      await setDoc(
        doc(db, "teachers", uid),
        { updatedAt: serverTimestamp(), lastStudent: selectedStudent.firstName, lastLang: lang },
        { merge: true }
      );
      setTtsMeta(
        `${tts.modelUsed} · ${tts.latencyMs} ms · ${Math.round(tts.byteLength / 1024)} KB (Firestore inline)`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTtsBusy(false);
    }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">
            <GraduationCap size={21} />
          </div>
          <div>
            <h1 className="brand-title">GradeSnap</h1>
            <p className="brand-sub">{sampleData.classInfo.name}</p>
          </div>
        </div>

        <nav className="nav-pills" aria-label="Primary navigation">
          <button className={`nav-pill ${tab === "overview" ? "active" : ""}`} onClick={() => setTab("overview")}>
            <LayoutDashboard size={15} />
            Overview
          </button>
          <button className={`nav-pill ${tab === "students" ? "active" : ""}`} onClick={() => setTab("students")}>
            <Users size={15} />
            Students ({students.length})
          </button>
          <button className={`nav-pill ${tab === "grade" ? "active" : ""}`} onClick={() => setTab("grade")}>
            <FileCheck2 size={15} />
            Grade Papers
          </button>
          <button className={`nav-pill ${tab === "reports" ? "active" : ""}`} onClick={() => setTab("reports")}>
            <Languages size={15} />
            Parent Reports
          </button>
        </nav>

        <div className="status-bar">
          <span className={`pill ${nanoState === "available" ? "pill-local" : "pill-cloud"}`}>
            {nanoState === "available" ? <Cpu size={14} /> : <Cloud size={14} />}
            {nanoLabel}
          </span>
          {nanoState === "downloadable" && (
            <button className="btn btn-secondary" onClick={onDownloadNano} disabled={downloadingNano}>
              {downloadingNano ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
              Download Nano
            </button>
          )}
          <span className="pill">
            <ShieldCheck size={14} />
            App Check
          </span>
        </div>
      </header>

      <main className="container">
        {error && (
          <div className="alert-error">
            <AlertCircle size={18} style={{ flexShrink: 0, marginTop: 1 }} />
            <div>
              <strong>Request failed:</strong> {error}
            </div>
          </div>
        )}

        {tab === "overview" && (
          <>
            <section className="hero-card">
              <div>
                <span className="hero-eyebrow">
                  <Sparkles size={13} />
                  Firebase AI Logic · Hybrid On-Device + Cloud
                </span>
                <h2 className="hero-title">Grade handwritten papers privately on-device. Send voice reports in every parent&apos;s language.</h2>
                <p className="card-desc" style={{ marginBottom: 16 }}>
                  {sampleData.assignment.title} · Cloud model: <strong>{runtimeCfg?.cloudModel ?? "gemini-3.5-flash-lite"}</strong> · TTS:{" "}
                  <strong>{runtimeCfg?.ttsModel ?? "gemini-3.8-flash-tts"}</strong>
                </p>
                <div className="controls">
                  <button className="btn btn-primary" onClick={() => setTab("grade")}>
                    <Upload size={15} />
                    Grade Worksheet
                  </button>
                  <button className="btn btn-secondary" onClick={() => setTab("students")}>
                    <Users size={15} />
                    View Student Graphs
                  </button>
                </div>
              </div>
              <img className="hero-img" src="/images/hero-grading.jpg" alt="Smartphone scanning math worksheet" />
            </section>

            <section className="stats-strip">
              <div className="stat-card peach">
                <div className="stat-icon"><Cpu size={19} /></div>
                <div>
                  <div className="stat-label">Graded On-Device ($0)</div>
                  <div className="stat-value">{onDeviceCount} pages</div>
                </div>
              </div>
              <div className="stat-card indigo">
                <div className="stat-icon"><TrendingUp size={19} /></div>
                <div>
                  <div className="stat-label">Class Average</div>
                  <div className="stat-value">{classStats.avg}%</div>
                </div>
              </div>
              <div className="stat-card sky">
                <div className="stat-icon"><Users size={19} /></div>
                <div>
                  <div className="stat-label">Student Profiles</div>
                  <div className="stat-value">{students.length} active</div>
                </div>
              </div>
              <div className="stat-card lavender">
                <div className="stat-icon"><Volume2 size={19} /></div>
                <div>
                  <div className="stat-label">Parent Reports Sent</div>
                  <div className="stat-value">{reportsCount} · {cloudCount}/{runtimeCfg?.dailyCloudGradingCap ?? 30} cloud</div>
                </div>
              </div>
            </section>

            <div className="grid-2">
              <section className="card">
                <div className="card-header">
                  <div className="card-title-row">
                    <BarChart3 size={18} color="#c2652a" />
                    <h3 className="card-title">Class Skill Performance</h3>
                  </div>
                  <span className="pill">4 Curriculum Skills</span>
                </div>
                <div className="seg-bar">
                  {classStats.skillAvgs.map((sk, i) => {
                    const colors = ["#0d7a5f", "#1f5685", "#111827", "#3b7a9e"];
                    return (
                      <div
                        key={sk.code}
                        className="seg-piece"
                        style={{ width: `${Math.max(18, sk.pct / 3)}%`, background: colors[i % colors.length] }}
                      >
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
                    <AlertTriangle size={18} color="#9a3412" />
                    <h3 className="card-title">Students Needing Support</h3>
                  </div>
                  <button className="btn btn-secondary" onClick={() => setTab("students")}>
                    View All <ArrowRight size={14} />
                  </button>
                </div>
                <p className="card-desc">Click any student to inspect their learning graph and generate a parent voice note.</p>
                <div className="roster-list">
                  {classStats.needingHelp.map((s) => {
                    const pct = s.quizHistory[s.quizHistory.length - 1]?.pct ?? 0;
                    return (
                      <button
                        key={s.id}
                        className="student-item"
                        onClick={() => {
                          selectStudent(s);
                          setTab("students");
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                          <div className="avatar">{s.firstName[0]}{s.lastName[0]}</div>
                          <div>
                            <div style={{ fontWeight: 700, fontSize: 14 }}>{s.firstName} {s.lastName}</div>
                            <div className="card-desc">Parent language: {s.parentLanguage}</div>
                          </div>
                        </div>
                        <span className="pill pill-warn">{pct}%</span>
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
                    <button
                      key={s.id}
                      className={`student-item ${s.id === selectedStudent.id ? "active" : ""}`}
                      onClick={() => selectStudent(s)}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <div className="avatar">{s.firstName[0]}{s.lastName[0]}</div>
                        <div>
                          <div style={{ fontWeight: 700, fontSize: 14 }}>{s.firstName} {s.lastName}</div>
                          <div className="card-desc">{s.parentLanguage}</div>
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
                  <div className="avatar" style={{ width: 44, height: 44, fontSize: 15 }}>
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
                  <button className="btn btn-primary" onClick={() => setTab("reports")}>
                    <Volume2 size={14} /> Parent Voice Report
                  </button>
                </div>
              </div>

              <div className="bar-chart-card">
                <div className="card-header">
                  <span style={{ fontWeight: 800, fontSize: 14 }}>Learning Progress Over Time</span>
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

              <h3 className="card-title" style={{ fontSize: 15 }}>Skill Breakdown &amp; Problem Areas</h3>
              {Object.entries(selectedStudent.skillScores).map(([code, pct]) => (
                <div key={code} className="skill-row">
                  <div className="skill-top">
                    <span>
                      <strong>{code}</strong> — {sampleData.assignment.skills[code as keyof typeof sampleData.assignment.skills]}
                    </span>
                    <span style={{ color: pct < 65 ? "#9a3412" : "#065f46" }}>{pct}%</span>
                  </div>
                  <div className="skill-track">
                    <div
                      className="skill-fill"
                      style={{ width: `${pct}%`, background: pct < 65 ? "#d97736" : "#5b5ea6" }}
                    />
                  </div>
                </div>
              ))}

              <h3 className="card-title" style={{ fontSize: 15 }}>Recent Mistakes to Practice</h3>
              <div className="answers-list">
                {selectedStudent.recentMistakes.length === 0 ? (
                  <p className="card-desc">No mistakes recorded on latest worksheet.</p>
                ) : (
                  selectedStudent.recentMistakes.map((m) => (
                    <div key={m.id} className="answer-row low-conf">
                      <span>
                        <strong>Q{m.id} ({m.skillCode})</strong> · Wrote <strong>{m.got || "blank"}</strong> (expected {m.expected})
                      </span>
                      <AlertTriangle size={16} color="#9a3412" />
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
                {gradeKind === "quiz" ? <FileCheck2 size={18} color="#c2652a" /> : <FileText size={18} color="#5b5ea6" />}
                <h2 className="card-title">Hybrid Worksheet &amp; Essay Grading</h2>
              </div>
              <div className="controls">
                <div className="nav-pills">
                  <button
                    className={`nav-pill ${gradeKind === "quiz" ? "active" : ""}`}
                    onClick={() => setGradeKind("quiz")}
                  >
                    <Cpu size={14} /> Quiz / Short-Answer (On-Device First)
                  </button>
                  <button
                    className={`nav-pill ${gradeKind === "essay" ? "active" : ""}`}
                    onClick={() => setGradeKind("essay")}
                  >
                    <Cloud size={14} /> Essay / Open-Ended (Cloud Escalation)
                  </button>
                </div>
              </div>
            </div>

            <div className="controls" style={{ justifyContent: "space-between" }}>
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
                      {showKeyEditor ? "Hide Answer Key" : `Edit Answer Key (${answerKey.length})`}
                    </button>
                    <button
                      className="btn btn-primary"
                      onClick={() => void onTrySampleWorksheet(selectedStudent)}
                      disabled={grading || !isFirebaseConfigured}
                    >
                      <Sparkles size={14} /> Try {selectedStudent.firstName}&apos;s Sample Sheet
                    </button>
                  </>
                )}
              </div>
            </div>

            {gradeKind === "quiz" && showKeyEditor && (
              <div style={{ background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 14, padding: 14, display: "flex", flexDirection: "column", gap: 8 }}>
                <div className="card-header">
                  <strong style={{ fontSize: 13.5 }}>Dynamic Answer Key (edit any question or add your own)</strong>
                  <button
                    className="btn btn-secondary"
                    onClick={() =>
                      setAnswerKey((prev) => [
                        ...prev,
                        { id: String(prev.length + 1), prompt: "", correctAnswer: "", points: 1, skillCode: "CUSTOM", type: "exact" },
                      ])
                    }
                  >
                    <Plus size={14} /> Add Question
                  </button>
                </div>
                {answerKey.map((q, idx) => (
                  <div key={q.id + "-" + idx} style={{ display: "grid", gridTemplateColumns: "54px 1fr 132px 140px 100px 36px", gap: 8, alignItems: "center" }}>
                    <input
                      className="select"
                      style={{ borderRadius: 10, padding: "0 8px" }}
                      value={q.id}
                      onChange={(e) =>
                        setAnswerKey((prev) => prev.map((item, i) => (i === idx ? { ...item, id: e.target.value } : item)))
                      }
                      placeholder="ID"
                    />
                    <input
                      className="select"
                      style={{ borderRadius: 10 }}
                      value={q.prompt}
                      onChange={(e) =>
                        setAnswerKey((prev) => prev.map((item, i) => (i === idx ? { ...item, prompt: e.target.value } : item)))
                      }
                      placeholder="Question prompt"
                    />
                    <select
                      className="select"
                      style={{ borderRadius: 10 }}
                      value={q.type ?? "exact"}
                      aria-label="Question type"
                      onChange={(e) =>
                        setAnswerKey((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, type: e.target.value as QuestionType } : item))
                        )
                      }
                    >
                      <option value="exact">Short answer</option>
                      <option value="choice">Multiple choice</option>
                      <option value="rating">Rating (not graded)</option>
                      <option value="open">Open answer (cloud)</option>
                    </select>
                    <input
                      className="select"
                      style={{ borderRadius: 10 }}
                      value={q.correctAnswer}
                      onChange={(e) =>
                        setAnswerKey((prev) => prev.map((item, i) => (i === idx ? { ...item, correctAnswer: e.target.value } : item)))
                      }
                      placeholder={q.type === "open" ? "Model answer" : q.type === "rating" ? "Scale, e.g. 1-5" : "Answer"}
                    />
                    <input
                      className="select"
                      style={{ borderRadius: 10 }}
                      value={q.skillCode}
                      onChange={(e) =>
                        setAnswerKey((prev) => prev.map((item, i) => (i === idx ? { ...item, skillCode: e.target.value } : item)))
                      }
                      placeholder="Skill"
                    />
                    <button
                      className="btn btn-secondary"
                      style={{ padding: 0, width: 36, height: 36 }}
                      onClick={() => setAnswerKey((prev) => prev.filter((_, i) => i !== idx))}
                      aria-label="Remove question"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {gradeKind === "essay" && (
              <input
                className="select"
                style={{ width: "100%", borderRadius: 12, height: 42 }}
                value={essayRubric}
                onChange={(e) => setEssayRubric(e.target.value)}
                placeholder="Optional topic or rubric (e.g., Grade 5 essay on the water cycle — check facts, structure, and spelling). Leave blank to auto-detect."
              />
            )}

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={onFileChange}
              style={{ display: "none" }}
            />
            <div
              className="upload-zone"
              onClick={() => !grading && isFirebaseConfigured && fileInputRef.current?.click()}
            >
              {grading ? (
                <>
                  <Loader2 size={26} className="spin" color="#c2652a" />
                  <strong>{gradeKind === "essay" ? "Analyzing open-ended work in Cloud..." : "Grading worksheet..."}</strong>
                </>
              ) : (
                <>
                  <Upload size={26} color="#c2652a" />
                  <strong>
                    {gradeKind === "essay"
                      ? "Upload any handwritten essay, paragraph, or open-ended page"
                      : `Upload handwritten worksheet photo (${answerKey.length}-question dynamic key)`}
                  </strong>
                  <span className="card-desc">
                    {gradeKind === "essay"
                      ? `Cloud Escalation (${runtimeCfg?.cloudModel ?? "gemini-3.5-flash-lite"}) · Full feedback + grammar fixes + live student graph update`
                      : "On-Device Gemini Nano first ($0, private) · Automatic Cloud fallback on non-Nano devices"}
                  </span>
                </>
              )}
            </div>

            {essayResult && (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div className="controls" style={{ justifyContent: "space-between" }}>
                  <span className="pill pill-cloud">
                    <Cloud size={14} /> Cloud Escalation · {essayResult.modelUsed} · {essayResult.latencyMs} ms
                  </span>
                  <strong>
                    {essayResult.studentName || selectedStudent.firstName} · {essayResult.detectedTopic} · {essayResult.score}/{essayResult.maxScore}
                  </strong>
                </div>
                <div className="report-box">{essayResult.summary}</div>
                <div className="grid-2">
                  <div className="stat-card indigo" style={{ gap: 6 }}>
                    <strong style={{ fontSize: 13.5 }}>Strengths</strong>
                    {essayResult.strengths.map((s, i) => (
                      <div key={i} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                        <CheckCircle2 size={14} color="#059669" /> {s}
                      </div>
                    ))}
                  </div>
                  <div className="stat-card peach" style={{ gap: 6 }}>
                    <strong style={{ fontSize: 13.5 }}>Areas to Improve</strong>
                    {essayResult.improvements.map((s, i) => (
                      <div key={i} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                        <AlertTriangle size={14} color="#9a3412" /> {s}
                      </div>
                    ))}
                  </div>
                </div>
                {essayResult.grammarFixes.length > 0 && (
                  <div className="answers-list">
                    {essayResult.grammarFixes.map((g, i) => (
                      <div key={i} className="answer-row">
                        <span><strong>Original:</strong> {g.original}</span>
                        <span style={{ color: "#065f46", fontWeight: 600 }}>Suggestion: {g.suggestion}</span>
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
                    {" · "}
                    {gradeResult.latencyMs} ms
                  </span>
                  <strong>
                    {gradeResult.payload.studentName || selectedStudent.firstName} · {gradeResult.score}/{gradeResult.maxScore}
                  </strong>
                </div>

                {gradeResult.escalation && (
                  <div className="card-desc" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <ArrowRight size={14} /> Sent to cloud: {gradeResult.escalation}
                  </div>
                )}

                <div className="answers-list">
                  {gradeResult.payload.answers.map((a) => {
                    const lowConf = a.confidence !== "high";
                    const partial = a.type === "open" && !a.correct && (a.awardedPoints ?? 0) > 0;
                    return (
                      <div key={a.id} className={`answer-row ${lowConf ? "low-conf" : ""}`}>
                        <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                          <span>
                            <strong>Q{a.id}</strong> · {a.studentAnswer || "Blank"}
                          </span>
                          {a.feedback && <span className="card-desc">{a.feedback}</span>}
                        </span>
                        <span className="answer-meta">
                          {lowConf && <AlertTriangle size={14} color="#9a3412" />}
                          <span className="card-desc">{a.type === "rating" ? "rating" : a.confidence}</span>
                          {a.graded === false ? (
                            <Star size={16} color="#64748b" aria-label="Not graded" />
                          ) : a.correct ? (
                            <CheckCircle2 size={16} color="#059669" aria-label="Correct" />
                          ) : partial ? (
                            <MinusCircle size={16} color="#b45309" aria-label="Partly correct" />
                          ) : (
                            <XCircle size={16} color="#dc2626" aria-label="Incorrect" />
                          )}
                        </span>
                      </div>
                    );
                  })}
                  {gradeResult.extraItems?.map((x, i) => (
                    <div key={`extra-${i}`} className="answer-row">
                      <span>
                        <strong>{x.label || "Extra"}</strong> · {x.studentAnswer || "Blank"}
                      </span>
                      <span className="answer-meta">
                        <span className="card-desc">not in key</span>
                      </span>
                    </div>
                  ))}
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
                  <Languages size={18} color="#7c3aed" />
                  <h2 className="card-title">Parent Report &amp; Voice Note</h2>
                </div>
                <span className="pill pill-cloud"><Cloud size={14} /> Cloud Only</span>
              </div>
              <p className="card-desc">
                Select any student to generate a grounded progress report translated into their parent&apos;s language with a natural TTS voice message.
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
                <button className="btn btn-secondary" onClick={onRunTtsAndSave} disabled={ttsBusy || !translatedReport}>
                  {ttsBusy ? <Loader2 size={15} className="spin" /> : <Volume2 size={15} />}
                  Voice Note
                </button>
              </div>

              {reportMeta && (
                <span className="pill pill-cloud" style={{ alignSelf: "flex-start" }}>
                  <Cloud size={14} /> {reportMeta}
                </span>
              )}
              {translatedReport && <div className="report-box">{translatedReport}</div>}
              {ttsMeta && (
                <span className="pill pill-local" style={{ alignSelf: "flex-start" }}>
                  <Volume2 size={14} /> {ttsMeta}
                </span>
              )}
              {audioDataUrl && <audio controls src={audioDataUrl} style={{ width: "100%" }} />}
            </div>

            <img className="hero-img" src="/images/parent-voice.jpg" alt="Parent listening to translated voice report" />
          </section>
        )}
      </main>
    </div>
  );
}
