import { AiProgress, EngineBadge } from "./components/AiProgress";
import { classStats, reportFacts, writePlan, writeReport, type Written } from "./lib/smart";
import { useEffect, useMemo, useState, useRef } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  BookOpen,
  CheckCircle2,
  Cloud,
  Copy,
  RefreshCw,
  Cpu,
  Download,
  FileCheck2,
  Languages,
  LayoutDashboard,
  Loader2,
  LogOut,
  Printer,
  Share2,
  PenLine,
  TrendingUp,
  Users,
  Volume2,
  X,
} from "lucide-react";
import { ensureGuestAuth, isFirebaseConfigured, loadRuntimeConfig } from "./firebase";
import {
  checkChromeNanoStatus,
  downloadChromeNano,
  synthesizeVoiceNote,
  withRetry,
  type AnswerKeyQuestion,
} from "./hybridAi";
import GradeWorkspace, { type SaveEntry } from "./GradeWorkspace";
import Avatar from "./components/Avatar";
import { LineChart } from "./components/charts";
import StudentDialog from "./components/StudentDialog";
import StudentsDashboard from "./components/StudentsDashboard";
import { nextAvatar, SAMPLE_AVATARS } from "./lib/avatars";
import { classTrend } from "./lib/perf";
import {
  deriveStudents,
  loadSharedReport,
  removeStudent,
  saveReportRecord,
  saveSharedReport,
  saveStudent,
  saveSubmission,
  subscribeReports,
  subscribeStudents,
  subscribeSubmissions,
  type ReportRecord,
  type RosterEntry,
  type SharedReport,
  type StudentRecord,
  type Submission,
} from "./lib/data";
import sampleData from "../../shared/sample-class/sample-assignment.json";
import { loadLocalKey, saveAnswerKey, storeLocalKey, subscribeAnswerKey, type SavedKey } from "./lib/answerKey";
import type { TeacherClass } from "./onboarding/teacherProfile";

type TabId = "overview" | "grade" | "students" | "reports" | "summary";

const LANGUAGES = ["Arabic", "French", "Swahili", "Hindi", "Spanish", "English"];
const PCT_BASE = [80, 60, 90, 50, 85, 70, 95, 65, 75, 55];

const INITIAL_STUDENTS: StudentRecord[] = sampleData.students.map((s, idx) => {
  const base = PCT_BASE[idx] ?? 75;
  return {
    ...s,
    avatar: SAMPLE_AVATARS[s.firstName],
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
  const [liveRoster, setLiveRoster] = useState<RosterEntry[]>(classData?.students ?? []);
  const [liveReports, setLiveReports] = useState<ReportRecord[]>([]);
  const [sampleReports, setSampleReports] = useState<ReportRecord[]>([]);
  const [dialog, setDialog] = useState<null | { student?: RosterEntry }>(null);
  const students = useMemo(() => (isSample ? sampleStudents : deriveStudents(liveRoster, subs)), [isSample, sampleStudents, liveRoster, subs]);
  const reports = isSample ? sampleReports : liveReports;
  const skills: Record<string, string> = isSample ? sampleData.assignment.skills : {};

  const [selectedStudentId, setSelectedStudentId] = useState<string>(students[0]?.id ?? "");
  const selectedStudent = students.find((s) => s.id === selectedStudentId) ?? students[0];

  const [nanoState, setNanoState] = useState("checking");
  const [nanoPct, setNanoPct] = useState<number | null>(null);
  const [nanoPromptDismissed, setNanoPromptDismissed] = useState<boolean>(() => {
    try { return sessionStorage.getItem("gradesnap_nano_prompt_dismissed") === "1"; } catch { return false; }
  });
  const [nanoDownloadErr, setNanoDownloadErr] = useState<string | null>(null);
  const [savedKey, setSavedKey] = useState<SavedKey | null>(() => (classData ? null : loadLocalKey()));
  const [keyReady, setKeyReady] = useState(!classData);
  const answerKey = savedKey?.questions ?? (sampleData.assignment.questions as AnswerKeyQuestion[]);
  const [onDeviceCount, setOnDeviceCount] = useState(0);
  const [cloudCount, setCloudCount] = useState(0);

  const [lang, setLang] = useState(selectedStudent?.parentLanguage ?? "English");
  const [report, setReport] = useState<Written | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [reportBusy, setReportBusy] = useState(false);
  const [voice, setVoice] = useState<{ url: string; meta: string } | null>(null);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const [summary, setSummary] = useState<Written | null>(null);
  const [summaryBusy, setSummaryBusy] = useState(false);
  const [planGo, setPlanGo] = useState(0);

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
    if (isFirebaseConfigured) void loadRuntimeConfig();
  }, [sharedToken]);

  // A real class: follow its saved pages live (the phone writes to the same place).
  const classId = classData?.profile.classId;
  useEffect(() => {
    if (!classId || sharedToken) return;
    const stops = [subscribeSubmissions(classId, setSubs), subscribeStudents(classId, setLiveRoster), subscribeReports(classId, setLiveReports), subscribeAnswerKey(classId, (k) => { setSavedKey(k); setKeyReady(true); }, onErr)];
    return () => stops.forEach((s) => s());
  }, [classId, sharedToken]);

  const onErr = (e: unknown) => setError(e instanceof Error ? e.message : String(e));

  // Older students (made before pictures existed) get a unique picture once, then it is saved with them.
  useEffect(() => {
    if (!classId || liveRoster.length === 0) return;
    const missing = liveRoster.filter((s) => !s.avatar);
    if (missing.length === 0) return;
    const used = liveRoster.map((s) => s.avatar);
    missing.forEach((m) => {
      const a = nextAvatar(used);
      used.push(a);
      saveStudent(classId, { ...m, avatar: a }, onErr);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [classId, liveRoster]);

  function storeKey(questions: AnswerKeyQuestion[], source: SavedKey["source"]) {
    if (!keyReady) return;
    const next: SavedKey = { questions, source, updatedAt: Date.now() };
    setSavedKey(next);
    if (classId) saveAnswerKey(classId, next, onErr);
    else storeLocalKey(next);
  }

  const keyStatus = !savedKey
    ? "Using the sample Quiz 1 key"
    : `${savedKey.source === "ai" ? "AI draft you approved" : "Your key"}, saved ${classId ? "to your class" : "in this browser"}`;

  function onSaveStudent(s: RosterEntry, another: boolean) {
    if (classId) saveStudent(classId, s, onErr);
    else
      setSampleStudents((prev) =>
        prev.some((x) => x.id === s.id)
          ? prev.map((x) => (x.id === s.id ? { ...x, ...s } : x))
          : [...prev, { ...s, quizHistory: [], skillScores: {}, recentMistakes: [] }]
      );
    setSelectedStudentId(s.id);
    if (!another) setDialog(null);
  }

  function onRemoveStudent(s: StudentRecord) {
    if (classId) removeStudent(classId, s.id, onErr);
    else setSampleStudents((prev) => prev.filter((x) => x.id !== s.id));
    const next = students.find((x) => x.id !== s.id);
    if (next) setSelectedStudentId(next.id);
  }

  function selectStudent(s: StudentRecord) {
    setSelectedStudentId(s.id);
    setLang(s.parentLanguage);
    setAttempt(0);
  }

  function dismissNanoPrompt() {
    setNanoPromptDismissed(true);
    try { sessionStorage.setItem("gradesnap_nano_prompt_dismissed", "1"); } catch { /* ignore */ }
  }

  async function onGetNano() {
    setNanoDownloadErr(null);
    setNanoState("downloading");
    setNanoPct(0);
    try {
      await downloadChromeNano(setNanoPct);
      const next = (await checkChromeNanoStatus()).state;
      setNanoState(next);
      if (next === "available") setNanoPromptDismissed(true);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setNanoDownloadErr(msg);
      setError(msg);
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
            const key = (e.key ?? answerKey).find((k) => k.id === a.id);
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

  async function onVoiceAndShare() {
    if (!report || !selectedStudent) return;
    setVoiceBusy(true);
    setError(null);
    try {
      const uid = await ensureGuestAuth();
      const tts = await withRetry(() => synthesizeVoiceNote(report.text, lang));
      setVoice({ url: tts.audioDataUrl, meta: `${tts.modelUsed} · ${(tts.latencyMs / 1000).toFixed(1)}s` });
      const token = crypto.randomUUID();
      await saveSharedReport(uid, token, { firstName: selectedStudent.firstName, translatedText: report.text, language: lang, audioDataUrl: tts.audioDataUrl });
      const url = `${window.location.origin}/?report=${token}`;
      setShareUrl(url);
      const rec: ReportRecord = {
        studentId: selectedStudent.id,
        studentName: `${selectedStudent.firstName} ${selectedStudent.lastName}`.trim(),
        language: lang,
        text: report.text,
        shareUrl: url,
        hasAudio: true,
        createdAt: Date.now(),
      };
      if (classId) saveReportRecord(classId, rec, onErr);
      else setSampleReports((prev) => [rec, ...prev]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setVoiceBusy(false);
    }
  }

  const graded = students.filter((s) => s.quizHistory.length > 0);
  const factsOf = (st: StudentRecord) => ({
    firstName: st.firstName, lastName: st.lastName, latestPct: latestPct(st) ?? 0,
    skillScores: st.skillScores as Record<string, number>, recentMistakes: st.recentMistakes,
  });

  // Nothing is written until the teacher presses Generate. A report already written for the same grades is shown again.
  const reportCache = useRef(new Map<string, Written>());
  const reportKey = selectedStudent && selectedStudent.quizHistory.length > 0
    ? `${selectedStudent.id}|${lang}|${reportFacts(factsOf(selectedStudent))}`
    : "";
  useEffect(() => {
    setReport(null);
    setVoice(null);
    setShareUrl(null);
    setReportBusy(false);
    if (tab !== "reports" || !reportKey || !selectedStudent) return;
    const cached = attempt <= 1 ? reportCache.current.get(reportKey) : undefined;
    if (cached) { setReport(cached); return; }
    if (attempt === 0) return;
    let stale = false;
    setReportBusy(true);
    setError(null);
    // a short pause so flicking through the dropdown does not start a request for every item
    const timer = setTimeout(async () => {
      try {
        await ensureGuestAuth();
        const written = await writeReport(factsOf(selectedStudent), lang);
        reportCache.current.set(reportKey, written);
        if (!stale) setReport(written);
      } catch (e) {
        if (!stale) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!stale) setReportBusy(false);
      }
    }, 300);
    return () => { stale = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, reportKey, attempt]);

  const stats = classStats(graded.map(factsOf));
  const planKey = graded.length ? stats.planFacts : "";
  // The counted plan shows at once; the AI-worded plan is written only when the teacher presses Generate.
  useEffect(() => { setSummary(null); setPlanGo(0); }, [planKey]);
  useEffect(() => {
    if (tab !== "summary" || !planKey || planGo === 0) return;
    let stale = false;
    setSummary(null);
    setSummaryBusy(true);
    void ensureGuestAuth()
      .then(() => writePlan(stats))
      .then((w) => { if (!stale) setSummary(w); })
      .catch(() => undefined) // the counted plan is still correct without any model
      .finally(() => { if (!stale) setSummaryBusy(false); });
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planGo]);

  const classAvg = graded.length ? Math.round(graded.reduce((a, s) => a + (latestPct(s) ?? 0), 0) / graded.length) : null;
  const needHelp = graded.filter((s) => (latestPct(s) ?? 100) < 70).sort((a, b) => (latestPct(a) ?? 0) - (latestPct(b) ?? 0));
  const trend = useMemo(() => classTrend(students, subs), [students, subs]);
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
              <div className="report-box" dir="auto" style={{ whiteSpace: "pre-line" }}>{shared.translatedText}</div>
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
            <span className="pill pill-cloud"><Cloud size={13} /> {cloudCount} cloud</span>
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
                <Stat cls="emerald" icon={<Volume2 size={18} />} label="Reports sent" value={`${reports.length}`} />
              </section>

              {trend.length > 0 && (
                <section className="card">
                  <div className="card-header">
                    <div className="card-title-row"><TrendingUp size={18} /><h3 className="card-title">Class progress</h3></div>
                    <span className="pill">{trend[trend.length - 1].value - trend[0].value >= 0 ? "+" : ""}{trend[trend.length - 1].value - trend[0].value} pts</span>
                  </div>
                  <LineChart points={trend} />
                </section>
              )}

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
              setAnswerKey={(k) => storeKey(k, savedKey?.source ?? "teacher")}
              approveAnswerKey={(k) => storeKey(k, "ai")}
              resetAnswerKey={!classId && savedKey ? () => { setSavedKey(null); storeLocalKey(null); } : undefined}
              keyStatus={keyStatus}
              keyReady={keyReady}
              nanoReady={nanoState === "available"}
              isSample={isSample}
              onGraded={(eng) => (eng === "on-device" ? setOnDeviceCount((c) => c + 1) : setCloudCount((c) => c + 1))}
              onSave={onSave}
            />
          </div>

          {tab === "students" && (
            <StudentsDashboard
              students={students}
              subs={subs}
              reports={reports}
              skills={skills}
              selectedId={selectedStudent?.id ?? ""}
              onSelect={(id) => { const f = students.find((x) => x.id === id); if (f) selectStudent(f); }}
              onAdd={() => setDialog({})}
              onEdit={(s) => setDialog({ student: { id: s.id, firstName: s.firstName, lastName: s.lastName, parentLanguage: s.parentLanguage, avatar: s.avatar } })}
              onRemove={onRemoveStudent}
              onGrade={() => setTab("grade")}
              onReport={(s) => { selectStudent(s); setTab("reports"); }}
            />
          )}

          {tab === "reports" && selectedStudent && (
            <section className="hero-card report-hero">
              <div style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
                <div className="controls">
                  <select className="select" value={selectedStudent.id} onChange={(e) => { const f = students.find((s) => s.id === e.target.value); if (f) selectStudent(f); }} aria-label="Student">
                    {students.map((s) => <option key={s.id} value={s.id}>{s.firstName} {s.lastName}</option>)}
                  </select>
                  <select className="select" value={lang} onChange={(e) => { setAttempt(0); setLang(e.target.value); }} aria-label="Language">
                    {Array.from(new Set([...LANGUAGES, lang])).map((l) => <option key={l}>{l}</option>)}
                  </select>
                </div>
                <div className="controls">
                  {report ? (
                    <button className="btn btn-secondary" onClick={() => setAttempt((n) => n + 1)} disabled={reportBusy} aria-label="Write again" title="Write again">
                      <RefreshCw size={15} />
                    </button>
                  ) : (
                    <button className="btn btn-primary" onClick={() => setAttempt(1)} disabled={reportBusy || selectedStudent.quizHistory.length === 0}>
                      {reportBusy ? <Loader2 size={15} className="spin" /> : <PenLine size={15} />} Generate
                    </button>
                  )}
                  <button className="btn btn-emerald" onClick={onVoiceAndShare} disabled={voiceBusy || !report}>
                    {voiceBusy ? <Loader2 size={15} className="spin" /> : <Volume2 size={15} />} Voice + link
                  </button>
                </div>
                {selectedStudent.quizHistory.length === 0 && <p className="card-desc">Grade a paper for {selectedStudent.firstName} first.</p>}

                {reportBusy && <AiProgress icon={<Languages size={18} />} title={`Writing in ${lang}`} steps={[`Reading ${selectedStudent.firstName}'s grades`, "Writing the note", "Checking every number"]} />}
                {voiceBusy && <AiProgress voice icon={<Volume2 size={18} />} title="Making the voice note" steps={["Recording the voice", "Saving for the parent", "Creating the link"]} />}
                {report && !reportBusy && (
                  <>
                    <EngineBadge onDevice={report.onDevice} />
                    <div className="report-box" dir="auto" style={{ whiteSpace: "pre-line" }}>{report.text}</div>
                  </>
                )}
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
              </div>
              {graded.length === 0 && <p className="card-desc">Grade some papers first.</p>}
              {graded.length > 0 && (summaryBusy ? (
                <AiProgress icon={<BarChart3 size={18} />} title="Planning tomorrow" steps={["Counting mistakes", "Writing the plan"]} />
              ) : (
                <div className="stat-card ink">
                  {summary && <EngineBadge onDevice={summary.onDevice} />}
                  <strong style={{ fontSize: 16, lineHeight: 1.5 }}>{summary?.text ?? stats.planFacts}</strong>
                  <div className="controls" style={{ marginTop: 10 }}>
                    <button className="btn btn-emerald" onClick={() => setPlanGo((n) => n + 1)}>
                      {summary ? <RefreshCw size={15} /> : <PenLine size={15} />} {summary ? "Write again" : "Generate plan"}
                    </button>
                  </div>
                </div>
              ))}
              {graded.length > 0 && (
                <div className="grid-2">
                  <div className="card" style={{ padding: 18 }}>
                    <h3 className="card-title" style={{ fontSize: 15 }}>Common mistakes</h3>
                    <div className="answers-list">
                      {stats.common.length === 0 && <p className="card-desc">No mistakes.</p>}
                      {stats.common.map((m) => (
                        <div key={`${m.id}-${m.skill}`} className="answer-row low-conf">
                          <span><strong>Question {m.id}</strong> · {m.skill}</span>
                          <span className="pill pill-warn">{m.count === 1 ? "1 student" : `${m.count} students`}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                    <div className="stat-card emerald">
                      <strong>Reteach next</strong>
                      {stats.reteach.map((sk) => <div key={sk} className="gw-line"><CheckCircle2 size={14} /> {sk[0].toUpperCase() + sk.slice(1)}</div>)}
                    </div>
                    <div className="stat-card ink">
                      <strong>Needs support</strong>
                      <div className="controls">
                        {stats.help.length === 0 && <span className="card-desc">Everyone is at 70% or above.</span>}
                        {stats.help.map((n) => <span key={n} className="pill pill-warn">{n}</span>)}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </section>
          )}
        </main>
      </div>
      {dialog && (
        <StudentDialog
          initial={dialog.student}
          usedAvatars={students.map((x) => x.avatar)}
          defaultLanguage={classData?.profile.defaultParentLanguage ?? "English"}
          onSave={onSaveStudent}
          onClose={() => setDialog(null)}
        />
      )}
      {!sharedToken && !nanoPromptDismissed && (nanoState === "downloadable" || nanoState === "downloading") && (
        <div
          className="modal-back"
          role="dialog"
          aria-modal="true"
          aria-label="Download Gemini Nano"
          onMouseDown={(e) => e.target === e.currentTarget && dismissNanoPrompt()}
        >
          <div className="modal" style={{ maxWidth: 440 }}>
            <div className="card-header">
              <div className="card-title-row">
                <Cpu size={18} color="#0d7a5f" />
                <h3 className="card-title">Download Gemini Nano</h3>
              </div>
              <button type="button" className="gw-icon" onClick={dismissNanoPrompt} aria-label="Close"><X size={16} /></button>
            </div>
            <p className="card-desc" style={{ margin: 0, lineHeight: 1.55 }}>
              In order to use GradeSnap for free and offline on this browser, download <strong>Gemini Nano</strong> once. Student worksheet photos stay on your device.
            </p>
            {nanoState === "downloading" && (
              <div className="gw-progress">
                <div className="gw-progress-top">
                  <span>{nanoPct === null || nanoPct === 0 ? "Starting Gemini Nano download…" : nanoPct >= 100 ? "Finishing setup…" : "Downloading Gemini Nano…"}</span>
                  <strong style={{ fontVariantNumeric: "tabular-nums" }}>{nanoPct ?? 0}%</strong>
                </div>
                <div className="gw-bar-track" style={{ background: "var(--surface-muted)" }}>
                  <div className="gw-bar-fill" style={{ width: `${Math.max(2, Math.min(100, nanoPct ?? 0))}%`, background: "var(--emerald)" }} />
                </div>
              </div>
            )}
            {nanoDownloadErr && (
              <div className="alert" style={{ margin: 0 }}>
                <AlertCircle size={15} /><span>{nanoDownloadErr}</span>
              </div>
            )}
            <div className="modal-actions">
              {nanoState === "downloading" ? (
                <button type="button" className="btn btn-secondary" onClick={dismissNanoPrompt}>
                  Hide (continues in background)
                </button>
              ) : (
                <>
                  <button type="button" className="btn btn-secondary" onClick={dismissNanoPrompt}>
                    Not now (use Cloud)
                  </button>
                  <button type="button" className="btn btn-emerald" onClick={onGetNano}>
                    <Download size={15} /> Download Gemini Nano
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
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
        <Avatar s={s} size={38} />
        <div style={{ textAlign: "left" }}>
          <div style={{ fontWeight: 700, fontSize: 13.5 }}>{s.firstName} {s.lastName}</div>
          <div className="card-desc" style={{ fontSize: 12 }}>{s.parentLanguage}</div>
        </div>
      </div>
      <span className={`pill ${pct === undefined ? "" : pct >= 70 ? "pill-local" : "pill-warn"}`}>{pct === undefined ? "New" : `${pct}%`}</span>
    </button>
  );
}
