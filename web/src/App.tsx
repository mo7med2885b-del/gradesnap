import { useEffect, useMemo, useState } from "react";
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
  Languages,
  LayoutDashboard,
  Loader2,
  LogOut,
  Printer,
  Share2,
  TrendingUp,
  Users,
  Volume2,
} from "lucide-react";
import { ensureGuestAuth, isFirebaseConfigured, loadRuntimeConfig, type RuntimeConfig } from "./firebase";
import {
  checkChromeNanoStatus,
  downloadChromeNano,
  generateClassSummary,
  generateParentReportAndTranslate,
  synthesizeVoiceNote,
  withRetry,
  type AnswerKeyQuestion,
  type ClassSummaryPayload,
} from "./hybridAi";
import GradeWorkspace, { type SaveEntry } from "./GradeWorkspace";
import {
  deriveStudents,
  loadSharedReport,
  saveSharedReport,
  saveSubmission,
  subscribeSubmissions,
  type SharedReport,
  type StudentRecord,
  type Submission,
} from "./lib/data";
import sampleData from "../../shared/sample-class/sample-assignment.json";
import type { TeacherClass } from "./onboarding/teacherProfile";

type TabId = "overview" | "grade" | "students" | "reports" | "summary";

const LANGUAGES = ["Arabic", "French", "Swahili", "Hindi", "Spanish", "English"];
const PCT_BASE = [80, 60, 90, 50, 85, 70, 95, 65, 75, 55];

const INITIAL_STUDENTS: StudentRecord[] = sampleData.students.map((s, idx) => {
  const base = PCT_BASE[idx] ?? 75;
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

const initials = (s: { firstName: string; lastName: string }) => `${s.firstName[0] ?? ""}${s.lastName[0] ?? ""}`.toUpperCase();
const latestPct = (s: StudentRecord) => s.quizHistory[s.quizHistory.length - 1]?.pct;

interface AppProps {
  classData?: TeacherClass;
  onSignOut?: () => void;
}

export default function App({ classData, onSignOut }: AppProps = {}) {
  const sharedToken = new URLSearchParams(window.location.search).get("report");
  const isSample = !classData;

  const [tab, setTab] = useState<TabId>("overview");
  const [sampleStudents, setSampleStudents] = useState<StudentRecord[]>(INITIAL_STUDENTS);
  const [subs, setSubs] = useState<Submission[]>([]);
  const roster = classData?.students ?? sampleData.students;
  const students = useMemo(() => (isSample ? sampleStudents : deriveStudents(roster, subs)), [isSample, sampleStudents, roster, subs]);
  const skills: Record<string, string> = isSample ? sampleData.assignment.skills : {};

  const [selectedStudentId, setSelectedStudentId] = useState<string>(students[0]?.id ?? "");
  const selectedStudent = students.find((s) => s.id === selectedStudentId) ?? students[0];

  const [nanoState, setNanoState] = useState("checking");
  const [nanoPct, setNanoPct] = useState<number | null>(null);
  const [runtimeCfg, setRuntimeCfg] = useState<RuntimeConfig | null>(null);
  const [answerKey, setAnswerKey] = useState<AnswerKeyQuestion[]>(sampleData.assignment.questions as AnswerKeyQuestion[]);
  const [onDeviceCount, setOnDeviceCount] = useState(0);
  const [cloudCount, setCloudCount] = useState(0);

  const [lang, setLang] = useState(selectedStudent?.parentLanguage ?? "English");
  const [report, setReport] = useState<{ text: string; meta: string } | null>(null);
  const [reportBusy, setReportBusy] = useState(false);
  const [voice, setVoice] = useState<{ url: string; meta: string } | null>(null);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const [summary, setSummary] = useState<{ data: ClassSummaryPayload; meta: string } | null>(null);
  const [summaryBusy, setSummaryBusy] = useState(false);

  const [error, setError] = useState<string | null>(null);

  // Parent share-link page (public)
  const [shared, setShared] = useState<SharedReport | null>(null);
  const [sharedLoading, setSharedLoading] = useState(Boolean(sharedToken));

  useEffect(() => {
    if (sharedToken) {
      if (!isFirebaseConfigured) return;
      void loadSharedReport(sharedToken)
        .then((r) => (r ? setShared(r) : setError("This report link was not found.")))
        .catch((e) => setError(String(e)))
        .finally(() => setSharedLoading(false));
      return;
    }
    void checkChromeNanoStatus().then(({ state }) => setNanoState(state));
    if (isFirebaseConfigured) void loadRuntimeConfig().then(setRuntimeCfg);
  }, [sharedToken]);

  // A real class: follow its saved pages live (the phone writes to the same place).
  const classId = classData?.profile.classId;
  useEffect(() => {
    if (!classId || sharedToken) return;
    return subscribeSubmissions(classId, setSubs);
  }, [classId, sharedToken]);

  function selectStudent(s: StudentRecord) {
    setSelectedStudentId(s.id);
    setLang(s.parentLanguage);
    setReport(null);
    setVoice(null);
    setShareUrl(null);
  }

  async function onGetNano() {
    setNanoState("downloading");
    setNanoPct(0);
    try {
      await downloadChromeNano(setNanoPct);
      setNanoState((await checkChromeNanoStatus()).state);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setNanoState("downloadable");
    } finally {
      setNanoPct(null);
    }
  }

  function onSave(entries: SaveEntry[]) {
    const now = Date.now();
    const subsToSave: Submission[] = entries.map((e) => {
      const st = students.find((s) => s.id === e.studentId)!;
      const name = `${st.firstName} ${st.lastName}`.trim();
      if (e.quiz) {
        const q = e.quiz;
        const graded = q.payload.answers.filter((a) => a.graded !== false);
        return {
          studentId: st.id,
          studentName: name,
          title: "Worksheet",
          score: q.score,
          maxScore: q.maxScore,
          pct: Math.round((q.score / Math.max(1, q.maxScore)) * 100),
          engine: q.engine,
          gradedAt: now,
          source: "web",
          answers: graded.map((a) => {
            const key = answerKey.find((k) => k.id === a.id);
            return { id: a.id, studentAnswer: a.studentAnswer, correct: a.correct, confidence: a.confidence, skillCode: key?.skillCode || "GEN", expected: key?.correctAnswer ?? "" };
          }),
        };
      }
      const s = e.essay!;
      return {
        studentId: st.id,
        studentName: name,
        title: "Essay",
        score: s.score,
        maxScore: s.maxScore,
        pct: Math.round((s.score / Math.max(1, s.maxScore)) * 100),
        engine: "cloud",
        gradedAt: now,
        source: "web",
        answers: s.improvements.map((imp, i) => ({
          id: `E${i + 1}`,
          studentAnswer: "Needs revision",
          correct: false,
          confidence: "high",
          skillCode: s.detectedTopic.slice(0, 12) || "ESSAY",
          expected: imp,
        })),
      };
    });

    if (classId) {
      subsToSave.forEach((s) => saveSubmission(classId, s, (e) => setError(e instanceof Error ? e.message : String(e))));
    } else {
      setSampleStudents((prev) =>
        prev.map((st) => {
          const mine = subsToSave.filter((s) => s.studentId === st.id);
          if (mine.length === 0) return st;
          const last = mine[mine.length - 1];
          return {
            ...st,
            lastEngine: last.engine,
            last: { score: last.score, max: last.maxScore, title: last.title },
            recentMistakes: last.answers.filter((a) => !a.correct).map((a) => ({ id: a.id, skillCode: a.skillCode, expected: a.expected, got: a.studentAnswer })),
            quizHistory: [...st.quizHistory, ...mine.map((s) => ({ label: "New", pct: s.pct }))].slice(-4),
          };
        })
      );
    }
    const first = subsToSave[0];
    if (first) setSelectedStudentId(first.studentId);
  }

  async function onRunReport() {
    if (!selectedStudent) return;
    setReportBusy(true);
    setError(null);
    setVoice(null);
    setShareUrl(null);
    try {
      await ensureGuestAuth();
      const pct = latestPct(selectedStudent) ?? 0;
      const score = selectedStudent.last?.score ?? Math.round(pct / 10);
      const max = selectedStudent.last?.max ?? 10;
      const wanted = new Set(selectedStudent.recentMistakes.map((m) => m.skillCode));
      const relevant = Object.fromEntries(Object.entries(skills).filter(([k]) => wanted.has(k) || wanted.size === 0));
      const res = await withRetry(() => generateParentReportAndTranslate(selectedStudent.firstName, lang, score, max, selectedStudent.recentMistakes, relevant));
      setReport({ text: res.translatedText, meta: `${res.modelUsed} · ${(res.latencyMs / 1000).toFixed(1)}s` });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReportBusy(false);
    }
  }

  async function onVoiceAndShare() {
    if (!report || !selectedStudent) return;
    setVoiceBusy(true);
    setError(null);
    try {
      const uid = await ensureGuestAuth();
      const tts = await withRetry(() => synthesizeVoiceNote(report.text, lang));
      setVoice({ url: tts.audioDataUrl, meta: `${tts.modelUsed} · ${(tts.latencyMs / 1000).toFixed(1)}s` });
      const token = `${selectedStudent.id}-${Date.now().toString(36)}`;
      await saveSharedReport(uid, token, { firstName: selectedStudent.firstName, translatedText: report.text, language: lang, audioDataUrl: tts.audioDataUrl });
      setShareUrl(`${window.location.origin}/?report=${token}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setVoiceBusy(false);
    }
  }

  async function onRunSummary() {
    setSummaryBusy(true);
    setError(null);
    try {
      await ensureGuestAuth();
      const payload = students
        .filter((s) => s.quizHistory.length > 0)
        .map((s) => ({ name: `${s.firstName} ${s.lastName}`.trim(), latestPct: latestPct(s) ?? 0, mistakes: s.recentMistakes }));
      const res = await withRetry(() => generateClassSummary(payload, skills));
      setSummary({ data: res.summary, meta: `${res.modelUsed} · ${(res.latencyMs / 1000).toFixed(1)}s` });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSummaryBusy(false);
    }
  }

  const graded = students.filter((s) => s.quizHistory.length > 0);
  const classAvg = graded.length ? Math.round(graded.reduce((a, s) => a + (latestPct(s) ?? 0), 0) / graded.length) : null;
  const needHelp = graded.filter((s) => (latestPct(s) ?? 100) < 70).sort((a, b) => (latestPct(a) ?? 0) - (latestPct(b) ?? 0));
  const skillAvgs = useMemo(() => {
    const codes = Array.from(new Set(graded.flatMap((s) => Object.keys(s.skillScores))));
    return codes.map((code) => {
      const vals = graded.map((s) => s.skillScores[code]).filter((v) => v !== undefined);
      return { code, desc: skills[code] ?? "", pct: Math.round(vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length)) };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [students]);

  // ---------- Parent share page ----------
  if (sharedToken) {
    return (
      <div className="share-wrap">
        <div className="card share-card">
          <div className="brand">
            <img className="brand-mark" src="/logo.png" alt="GradeSnap" />
            <div>
              <h1 className="brand-title" style={{ color: "var(--text)" }}>{shared ? `Report for ${shared.firstName}` : "GradeSnap"}</h1>
              {shared && <p className="brand-sub" style={{ color: "var(--text-muted)" }}>{shared.language}</p>}
            </div>
          </div>
          {sharedLoading && <p className="card-desc"><Loader2 size={14} className="spin" /> Loading…</p>}
          {error && <div className="alert-error"><AlertCircle size={16} />{error}</div>}
          {shared && (
            <>
              {shared.audioDataUrl && <audio controls src={shared.audioDataUrl} style={{ width: "100%" }} />}
              <div className="report-box">{shared.translatedText}</div>
            </>
          )}
        </div>
      </div>
    );
  }

  const nav: Array<{ id: TabId; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: "overview", label: "Overview", icon: <LayoutDashboard size={16} /> },
    { id: "grade", label: "Grade", icon: <FileCheck2 size={16} />, badge: onDeviceCount + cloudCount || undefined },
    { id: "students", label: "Students", icon: <Users size={16} />, badge: students.length },
    { id: "reports", label: "Reports", icon: <Languages size={16} /> },
    { id: "summary", label: "Summary", icon: <BookOpen size={16} /> },
  ];
  const titles: Record<TabId, string> = { overview: "Overview", grade: "Grade", students: "Students", reports: "Parent report", summary: "Class summary" };

  return (
    <div className="workspace-shell">
      <aside className="sidebar">
        <div className="brand">
          <img className="brand-mark" src="/logo.png" alt="GradeSnap" />
          <div>
            <h1 className="brand-title">GradeSnap</h1>
          </div>
        </div>

        <div className="class-switcher">
          <div className="class-switcher-name">{classData?.profile.className ?? sampleData.classInfo.name}</div>
          <div className="card-desc" style={{ fontSize: 11.5 }}>{classData ? classData.profile.displayName : "Sample class"}</div>
        </div>

        <nav className="side-nav" aria-label="Main">
          {nav.map((n) => (
            <button key={n.id} className={`side-item ${tab === n.id ? "active" : ""}`} onClick={() => setTab(n.id)}>
              <span className="side-item-left">{n.icon} {n.label}</span>
              {n.badge ? <span className="side-badge">{n.badge}</span> : null}
            </button>
          ))}
          <a className="side-item" href="/worksheet-template.html" target="_blank" rel="noreferrer">
            <span className="side-item-left"><Printer size={16} /> Print sheet</span>
          </a>
        </nav>

        <div className="sidebar-footer">
          <span className={`pill ${nanoState === "available" ? "pill-local" : "pill-cloud"}`}>
            {nanoState === "available" ? <Cpu size={13} /> : <Cloud size={13} />}
            {nanoState === "available" ? "Nano ready" : nanoState === "downloading" ? `Nano ${nanoPct ?? 0}%` : nanoState === "checking" ? "Checking…" : "Cloud mode"}
          </span>
          {nanoState === "downloadable" && (
            <button className="btn btn-emerald" style={{ width: "100%", height: 36 }} onClick={onGetNano}>
              <Download size={14} /> Get Nano
            </button>
          )}
          {onSignOut && (
            <button className="btn btn-secondary" style={{ width: "100%", height: 36 }} onClick={onSignOut}>
              <LogOut size={14} /> {classData ? "Sign out" : "Leave sample"}
            </button>
          )}
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <h2 className="page-heading">{titles[tab]}</h2>
          <div className="status-bar">
            <span className="pill pill-local"><Cpu size={13} /> {onDeviceCount} on-device</span>
            <span className="pill pill-cloud"><Cloud size={13} /> {cloudCount}/{runtimeCfg?.dailyCloudGradingCap ?? 30} cloud</span>
          </div>
        </header>

        <main className="container">
          {error && (
            <div className="alert-error" role="alert">
              <AlertCircle size={18} style={{ flexShrink: 0 }} />
              <div style={{ flex: 1 }}>{error}</div>
              <button className="gw-icon" onClick={() => setError(null)} aria-label="Dismiss">×</button>
            </div>
          )}

          {tab === "overview" && (
            <>
              <section className="hero-card">
                <div>
                  <h2 className="hero-title">Grade on the device. Tell every parent.</h2>
                  <div className="controls" style={{ marginTop: 18 }}>
                    <button className="btn btn-primary" onClick={() => setTab("grade")}><FileCheck2 size={15} /> Grade papers</button>
                    <button className="btn btn-secondary" onClick={() => setTab("summary")}><BookOpen size={15} /> Class summary</button>
                  </div>
                </div>
                <img className="hero-img" src="/onboarding-art.jpg" alt="" />
              </section>

              <section className="stats-strip">
                <Stat cls="emerald" icon={<Cpu size={18} />} label="Graded on-device" value={`${isSample ? onDeviceCount : subs.filter((s) => s.engine === "on-device").length}`} />
                <Stat cls="steel" icon={<TrendingUp size={18} />} label="Class average" value={classAvg === null ? "–" : `${classAvg}%`} />
                <Stat cls="ink" icon={<Users size={18} />} label="Students" value={`${students.length}`} />
                <Stat cls="emerald" icon={<Volume2 size={18} />} label="With grades" value={`${graded.length}`} />
              </section>

              {graded.length === 0 ? (
                <section className="card empty">
                  <FileCheck2 size={28} />
                  <strong>No grades yet</strong>
                  <button className="btn btn-primary" onClick={() => setTab("grade")}>Grade your first papers</button>
                </section>
              ) : (
                <div className="grid-2">
                  <section className="card">
                    <div className="card-header">
                      <div className="card-title-row"><BarChart3 size={18} /><h3 className="card-title">Skills</h3></div>
                      <span className="pill">{skillAvgs.length}</span>
                    </div>
                    {skillAvgs.map((sk, i) => (
                      <div key={sk.code} className="skill-row">
                        <div className="skill-top"><span>{sk.code}{sk.desc ? ` · ${sk.desc}` : ""}</span><span>{sk.pct}%</span></div>
                        <div className="skill-track"><div className="skill-fill" style={{ width: `${sk.pct}%`, background: ["#0f1115", "#1f5685", "#0d7a5f", "#3b7a9e"][i % 4] }} /></div>
                      </div>
                    ))}
                  </section>

                  <section className="card">
                    <div className="card-header">
                      <div className="card-title-row"><AlertTriangle size={18} color="#8a4b08" /><h3 className="card-title">Needs attention</h3></div>
                      <button className="btn btn-secondary" onClick={() => setTab("students")}>All <ArrowRight size={14} /></button>
                    </div>
                    <div className="roster-list">
                      {needHelp.length === 0 && <p className="card-desc">Everyone is above 70%.</p>}
                      {needHelp.map((s) => (
                        <StudentRow key={s.id} s={s} onClick={() => { selectStudent(s); setTab("students"); }} />
                      ))}
                    </div>
                  </section>
                </div>
              )}
            </>
          )}

          {/* Always mounted so a running batch keeps going when you switch tabs */}
          <div hidden={tab !== "grade"}>
            <GradeWorkspace
              students={students}
              answerKey={answerKey}
              setAnswerKey={setAnswerKey}
              nanoReady={nanoState === "available"}
              isSample={isSample}
              onGraded={(eng) => (eng === "on-device" ? setOnDeviceCount((c) => c + 1) : setCloudCount((c) => c + 1))}
              onSave={onSave}
            />
          </div>

          {tab === "students" && selectedStudent && (
            <section className="students-layout">
              <div className="card">
                <div className="card-header">
                  <h3 className="card-title">Class</h3>
                  <span className="pill">{students.length}</span>
                </div>
                <div className="roster-list">
                  {students.map((s) => (
                    <StudentRow key={s.id} s={s} active={s.id === selectedStudent.id} onClick={() => selectStudent(s)} />
                  ))}
                </div>
              </div>

              <div className="card">
                <div className="card-header">
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <div className="avatar" style={{ width: 44, height: 44 }}>{initials(selectedStudent)}</div>
                    <div>
                      <h2 className="card-title">{selectedStudent.firstName} {selectedStudent.lastName}</h2>
                      <p className="card-desc">{selectedStudent.parentLanguage}</p>
                    </div>
                  </div>
                  <div className="controls">
                    <button className="btn btn-secondary" onClick={() => setTab("grade")}><FileCheck2 size={14} /> Grade</button>
                    <button className="btn btn-emerald" onClick={() => setTab("reports")}><Volume2 size={14} /> Report</button>
                  </div>
                </div>

                {selectedStudent.quizHistory.length === 0 ? (
                  <p className="card-desc">No grades yet.</p>
                ) : (
                  <>
                    <div className="bar-chart-card">
                      <div className="bar-chart">
                        {selectedStudent.quizHistory.map((pt, i) => (
                          <div key={`${pt.label}-${i}`} className="bar-col">
                            <span className="bar-val">{pt.pct}%</span>
                            <div className="bar-track"><div className="bar-fill" style={{ height: `${pt.pct}%` }} /></div>
                            <span className="bar-lbl">{pt.label}</span>
                          </div>
                        ))}
                      </div>
                    </div>

                    {Object.entries(selectedStudent.skillScores).map(([code, pct]) => (
                      <div key={code} className="skill-row">
                        <div className="skill-top"><span><strong>{code}</strong>{skills[code] ? ` · ${skills[code]}` : ""}</span><span>{pct}%</span></div>
                        <div className="skill-track"><div className="skill-fill" style={{ width: `${pct}%`, background: pct < 65 ? "#b45309" : "#0d7a5f" }} /></div>
                      </div>
                    ))}

                    {selectedStudent.recentMistakes.length > 0 && (
                      <div className="answers-list">
                        {selectedStudent.recentMistakes.map((m) => (
                          <div key={m.id} className="answer-row low-conf">
                            <span><strong>{m.id}</strong> · wrote <strong>{m.got || "blank"}</strong>, expected {m.expected}</span>
                            <span className="card-desc">{m.skillCode}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            </section>
          )}

          {tab === "reports" && selectedStudent && (
            <section className="hero-card report-hero">
              <div style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
                <div className="controls">
                  <select className="select" value={selectedStudent.id} onChange={(e) => { const f = students.find((s) => s.id === e.target.value); if (f) selectStudent(f); }} aria-label="Student">
                    {students.map((s) => <option key={s.id} value={s.id}>{s.firstName} {s.lastName}</option>)}
                  </select>
                  <select className="select" value={lang} onChange={(e) => setLang(e.target.value)} aria-label="Language">
                    {Array.from(new Set([...LANGUAGES, lang])).map((l) => <option key={l}>{l}</option>)}
                  </select>
                </div>
                <div className="controls">
                  <button className="btn btn-primary" onClick={onRunReport} disabled={reportBusy || selectedStudent.quizHistory.length === 0}>
                    {reportBusy ? <Loader2 size={15} className="spin" /> : <Languages size={15} />} Write report
                  </button>
                  <button className="btn btn-emerald" onClick={onVoiceAndShare} disabled={voiceBusy || !report}>
                    {voiceBusy ? <Loader2 size={15} className="spin" /> : <Volume2 size={15} />} Voice + link
                  </button>
                </div>
                {selectedStudent.quizHistory.length === 0 && <p className="card-desc">Grade a paper for {selectedStudent.firstName} first.</p>}

                {reportBusy && <div className="report-box skeleton">Writing in {lang}…</div>}
                {report && !reportBusy && (
                  <>
                    <div className="report-box" dir="auto">{report.text}</div>
                    <span className="pill pill-cloud" style={{ alignSelf: "flex-start" }}><Cloud size={13} /> {report.meta}</span>
                  </>
                )}
                {voiceBusy && <div className="report-box skeleton">Recording the voice note…</div>}
                {voice && <audio controls src={voice.url} style={{ width: "100%" }} />}
                {shareUrl && (
                  <div className="answer-row share-row">
                    <span className="share-link"><Share2 size={14} /> <a href={shareUrl} target="_blank" rel="noreferrer">{shareUrl}</a></span>
                    <button className="btn btn-secondary" style={{ height: 32 }} onClick={() => { void navigator.clipboard.writeText(shareUrl); setCopied(true); setTimeout(() => setCopied(false), 1800); }}>
                      <Copy size={13} /> {copied ? "Copied" : "Copy"}
                    </button>
                  </div>
                )}
              </div>
              <img className="hero-img" src="/images/parent-voice-dark.jpg" alt="" />
            </section>
          )}

          {tab === "summary" && (
            <section className="card">
              <div className="card-header">
                <div className="card-title-row"><BookOpen size={18} /><h2 className="card-title">What to reteach</h2></div>
                <button className="btn btn-primary" onClick={onRunSummary} disabled={summaryBusy || graded.length === 0}>
                  {summaryBusy ? <Loader2 size={15} className="spin" /> : <BarChart3 size={15} />} Analyze class
                </button>
              </div>
              {graded.length === 0 && <p className="card-desc">Grade some papers first.</p>}
              {summaryBusy && <div className="report-box skeleton">Reading {graded.length} students…</div>}
              {summary && !summaryBusy && (
                <div className="grid-2">
                  <div className="card" style={{ padding: 18 }}>
                    <h3 className="card-title" style={{ fontSize: 15 }}>Common mistakes</h3>
                    <div className="answers-list">
                      {summary.data.commonMistakes.map((m, i) => (
                        <div key={i} className="answer-row low-conf">
                          <span><strong>{m.questionId}</strong> · {m.pattern}</span>
                          <span className="pill pill-warn">{m.count}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                    <div className="stat-card emerald">
                      <strong>Reteach next</strong>
                      {summary.data.reteachSkills.map((sk, i) => <div key={i} className="gw-line"><CheckCircle2 size={14} /> {sk}</div>)}
                    </div>
                    <div className="stat-card ink">
                      <strong>Needs support</strong>
                      <div className="controls">{summary.data.studentsNeedingHelp.map((n, i) => <span key={i} className="pill pill-warn">{n}</span>)}</div>
                    </div>
                  </div>
                </div>
              )}
              {summary && <span className="pill pill-cloud" style={{ alignSelf: "flex-start" }}><Cloud size={13} /> {summary.meta}</span>}
            </section>
          )}
        </main>
      </div>
    </div>
  );
}

function Stat({ cls, icon, label, value }: { cls: string; icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className={`stat-card ${cls}`}>
      <div className="stat-icon">{icon}</div>
      <div>
        <div className="stat-label">{label}</div>
        <div className="stat-value">{value}</div>
      </div>
    </div>
  );
}

function StudentRow({ s, active, onClick }: { s: StudentRecord; active?: boolean; onClick: () => void }) {
  const pct = latestPct(s);
  return (
    <button className={`student-item ${active ? "active" : ""}`} onClick={onClick}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <div className="avatar">{initials(s)}</div>
        <div style={{ textAlign: "left" }}>
          <div style={{ fontWeight: 700, fontSize: 13.5 }}>{s.firstName} {s.lastName}</div>
          <div className="card-desc" style={{ fontSize: 12 }}>{s.parentLanguage}</div>
        </div>
      </div>
      <span className={`pill ${pct === undefined ? "" : pct >= 70 ? "pill-local" : "pill-warn"}`}>{pct === undefined ? "New" : `${pct}%`}</span>
    </button>
  );
}
