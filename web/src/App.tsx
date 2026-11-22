import { useEffect, useRef, useState } from "react";
import { InferenceMode } from "firebase/ai";
import { doc, serverTimestamp, setDoc } from "firebase/firestore";
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Cloud,
  Cpu,
  Download,
  FileCheck2,
  GraduationCap,
  Languages,
  Loader2,
  ShieldCheck,
  Upload,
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
  gradeWorksheetPhoto,
  synthesizeVoiceNote,
  type GradeResult,
} from "./hybridAi";
import sampleData from "../../shared/sample-class/sample-assignment.json";

const LANGUAGES = ["Arabic", "French", "Swahili", "Hindi", "Spanish", "English"];

export default function App() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [nanoState, setNanoState] = useState<string>("checking");
  const [nanoLabel, setNanoLabel] = useState("Checking Chrome Nano...");
  const [downloadingNano, setDownloadingNano] = useState(false);

  const [runtimeCfg, setRuntimeCfg] = useState<RuntimeConfig | null>(null);
  const [mode, setMode] = useState<InferenceMode>(InferenceMode.PREFER_ON_DEVICE);
  const [grading, setGrading] = useState(false);
  const [gradeResult, setGradeResult] = useState<GradeResult | null>(null);
  const [onDeviceCount, setOnDeviceCount] = useState(0);
  const [cloudCount, setCloudCount] = useState(0);

  const [lang, setLang] = useState("Arabic");
  const [reportBusy, setReportBusy] = useState(false);
  const [translatedReport, setTranslatedReport] = useState<string | null>(null);
  const [reportMeta, setReportMeta] = useState<string | null>(null);

  const [ttsBusy, setTtsBusy] = useState(false);
  const [audioDataUrl, setAudioDataUrl] = useState<string | null>(null);
  const [ttsMeta, setTtsMeta] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);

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

  async function onDownloadNano() {
    setDownloadingNano(true);
    setError(null);
    try {
      const msg = await downloadChromeNano((pct) => setNanoLabel(`Downloading Gemini Nano (${pct}%)`));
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

  async function onFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setGrading(true);
    setError(null);
    setGradeResult(null);
    try {
      await ensureGuestAuth();
      const res = await gradeWorksheetPhoto(file, mode);
      setGradeResult(res);
      if (res.engine === "on-device") setOnDeviceCount((c) => c + 1);
      else setCloudCount((c) => c + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setGrading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function onRunReport() {
    setReportBusy(true);
    setError(null);
    setAudioDataUrl(null);
    setTtsMeta(null);
    try {
      await ensureGuestAuth();
      const wrongAnswers = gradeResult
        ? gradeResult.payload.answers
            .filter((a) => !a.correct)
            .map((a) => {
              const q = sampleData.assignment.questions.find((item) => item.id === a.id);
              return {
                id: a.id,
                skillCode: q?.skillCode || "M5.GEN",
                expected: q?.correctAnswer || "",
                got: a.studentAnswer,
              };
            })
        : [
            { id: "7", skillCode: "M5.FRC", expected: "3/4", got: "2/6" },
            { id: "10", skillCode: "M5.DEC", expected: "3.5", got: "3.1" },
          ];

      const res = await generateParentReportAndTranslate(
        gradeResult?.payload.studentName || "Amina",
        lang,
        gradeResult?.score ?? 8,
        gradeResult?.maxScore ?? 10,
        wrongAnswers
      );
      setTranslatedReport(res.translatedText);
      setReportMeta(`Generated via ${res.modelUsed} in ${res.latencyMs} ms`);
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
        { updatedAt: serverTimestamp(), lastSpikeLang: lang },
        { merge: true }
      );
      setTtsMeta(
        `${tts.modelUsed} · ${tts.latencyMs} ms · ${Math.round(tts.byteLength / 1024)} KB (stored in Firestore)`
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
            <GraduationCap size={20} />
          </div>
          <div>
            <h1 className="brand-title">GradeSnap</h1>
            <p className="brand-sub">{sampleData.classInfo.name} · {sampleData.assignment.title}</p>
          </div>
        </div>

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
            App Check Active
          </span>
        </div>
      </header>

      <main className="container">
        <section className="stats-strip">
          <div className="stat-card">
            <div className="stat-icon">
              <Cpu size={18} />
            </div>
            <div>
              <div className="stat-label">Graded On-Device ($0)</div>
              <div className="stat-value">{onDeviceCount} pages</div>
            </div>
          </div>

          <div className="stat-card">
            <div className="stat-icon">
              <Cloud size={18} />
            </div>
            <div>
              <div className="stat-label">Cloud Fallback Used</div>
              <div className="stat-value">
                {cloudCount} / {runtimeCfg?.dailyCloudGradingCap ?? 30} today
              </div>
            </div>
          </div>

          <div className="stat-card">
            <div className="stat-icon">
              <BookOpen size={18} />
            </div>
            <div>
              <div className="stat-label">Active Cloud Model (Remote Config)</div>
              <div className="stat-value">{runtimeCfg?.cloudModel ?? "gemini-3.8-flash"}</div>
            </div>
          </div>

          <div className="stat-card">
            <div className="stat-icon">
              <Volume2 size={18} />
            </div>
            <div>
              <div className="stat-label">Voice Report Model</div>
              <div className="stat-value">{runtimeCfg?.ttsModel ?? "gemini-3.8-flash-tts"}</div>
            </div>
          </div>
        </section>

        {error && (
          <div className="alert-error">
            <AlertCircle size={18} style={{ flexShrink: 0, marginTop: 1 }} />
            <div>
              <strong>Request failed:</strong> {error}
            </div>
          </div>
        )}

        <div className="grid-2">
          <section className="card">
            <div className="card-header">
              <div className="card-title-row">
                <FileCheck2 size={18} color="#0f766e" />
                <h2 className="card-title">Worksheet Grading</h2>
              </div>
              <select
                className="select"
                value={mode}
                onChange={(e) => setMode(e.target.value as InferenceMode)}
              >
                <option value={InferenceMode.PREFER_ON_DEVICE}>Prefer On-Device (Hybrid)</option>
                <option value={InferenceMode.ONLY_IN_CLOUD}>Cloud Only (Fallback)</option>
              </select>
            </div>
            <p className="card-desc">
              Upload a worksheet photo. Runs on-device with Gemini Nano when available, or falls back to Cloud Gemini seamlessly.
            </p>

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
                  <Loader2 size={24} className="spin" color="#0f766e" />
                  <strong>Grading worksheet...</strong>
                </>
              ) : (
                <>
                  <Upload size={24} color="#0f766e" />
                  <strong>Click to upload worksheet photo</strong>
                  <span className="card-desc">JPEG or PNG · 10-question answer key loaded</span>
                </>
              )}
            </div>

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
                    {gradeResult.payload.studentName || "Unreadable name"} · {gradeResult.score}/{gradeResult.maxScore}
                  </strong>
                </div>

                <div className="answers-list">
                  {gradeResult.payload.answers.map((a) => {
                    const lowConf = a.confidence !== "high";
                    return (
                      <div key={a.id} className={`answer-row ${lowConf ? "low-conf" : ""}`}>
                        <span>
                          <strong>Q{a.id}</strong> · {a.studentAnswer || "Blank"}
                        </span>
                        <span className="answer-meta">
                          {lowConf && <AlertTriangle size={14} color="#92400e" />}
                          <span className="card-desc">{a.confidence}</span>
                          {a.correct ? (
                            <CheckCircle2 size={16} color="#059669" />
                          ) : (
                            <XCircle size={16} color="#dc2626" />
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </section>

          <section className="card">
            <div className="card-header">
              <div className="card-title-row">
                <Languages size={18} color="#0f766e" />
                <h2 className="card-title">Parent Report &amp; Voice Note</h2>
              </div>
              <span className="pill pill-cloud">
                <Cloud size={14} />
                Cloud Only
              </span>
            </div>
            <p className="card-desc">
              Grounded in the assignment answer key and skill codes. Translated into the parent&apos;s language with a voice message.
            </p>

            <div className="controls">
              <select className="select" value={lang} onChange={(e) => setLang(e.target.value)}>
                {LANGUAGES.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
              <button
                className="btn btn-primary"
                onClick={onRunReport}
                disabled={reportBusy || !isFirebaseConfigured}
              >
                {reportBusy ? <Loader2 size={15} className="spin" /> : <Languages size={15} />}
                Generate Report
              </button>
              <button
                className="btn btn-secondary"
                onClick={onRunTtsAndSave}
                disabled={ttsBusy || !translatedReport}
              >
                {ttsBusy ? <Loader2 size={15} className="spin" /> : <Volume2 size={15} />}
                Voice Note
              </button>
            </div>

            {reportMeta && (
              <span className="pill pill-cloud" style={{ alignSelf: "flex-start" }}>
                <Cloud size={14} />
                {reportMeta}
              </span>
            )}

            {translatedReport && <div className="report-box">{translatedReport}</div>}

            {ttsMeta && (
              <span className="pill pill-local" style={{ alignSelf: "flex-start" }}>
                <Volume2 size={14} />
                {ttsMeta}
              </span>
            )}

            {audioDataUrl && <audio controls src={audioDataUrl} style={{ width: "100%" }} />}
          </section>
        </div>
      </main>
    </div>
  );
}
