import { useEffect, useState } from "react";
import { InferenceMode } from "firebase/ai";
import { isFirebaseConfigured } from "./firebase";
import {
  checkChromeNanoStatus,
  generateParentReportAndTranslate,
  gradeWorksheetPhoto,
  type GradeResult,
} from "./hybridAi";

const LANGUAGES = ["Arabic", "French", "Swahili", "Hindi", "Spanish", "English"];

export default function App() {
  const [nanoStatus, setNanoStatus] = useState("Checking Chrome Nano...");
  const [mode, setMode] = useState<InferenceMode>(InferenceMode.PREFER_ON_DEVICE);
  const [grading, setGrading] = useState(false);
  const [gradeResult, setGradeResult] = useState<GradeResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [lang, setLang] = useState("Arabic");
  const [reportBusy, setReportBusy] = useState(false);
  const [translatedReport, setTranslatedReport] = useState<string | null>(null);

  useEffect(() => {
    void checkChromeNanoStatus().then(setNanoStatus);
  }, []);

  async function onFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setGrading(true);
    setError(null);
    setGradeResult(null);
    try {
      const res = await gradeWorksheetPhoto(file, mode);
      setGradeResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setGrading(false);
    }
  }

  async function onRunReport() {
    setReportBusy(true);
    setError(null);
    try {
      const res = await generateParentReportAndTranslate(
        gradeResult?.payload.studentName || "Amina",
        lang,
        gradeResult?.score ?? 8,
        gradeResult?.maxScore ?? 10,
        [
          { id: "7", skillCode: "M5.FRC", expected: "3/4", got: "2/6" },
          { id: "10", skillCode: "M5.DEC", expected: "3.5", got: "3.1" },
        ]
      );
      setTranslatedReport(`${res.translatedText}\n\n(${res.latencyMs} ms · Cloud ONLY_IN_CLOUD)`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setReportBusy(false);
    }
  }

  return (
    <main style={{ maxWidth: 820, margin: "32px auto", padding: "0 20px", fontFamily: "system-ui, sans-serif" }}>
      <h1>GradeSnap — Day-1 Hybrid AI Web Spike</h1>
      <p style={{ color: "#4b5563" }}>
        Status: <strong>{isFirebaseConfigured ? "Firebase config loaded" : "Missing web/.env.local"}</strong> · {nanoStatus}
      </p>

      <section style={{ border: "1px solid #e5e7eb", borderRadius: 12, padding: 16, marginTop: 16 }}>
        <h2>1. Worksheet Photo Grading (Hybrid)</h2>
        <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
          <label>
            Mode:{" "}
            <select value={mode} onChange={(e) => setMode(e.target.value as InferenceMode)}>
              <option value={InferenceMode.PREFER_ON_DEVICE}>PREFER_ON_DEVICE (Hybrid)</option>
              <option value={InferenceMode.ONLY_IN_CLOUD}>ONLY_IN_CLOUD (Force Fallback)</option>
            </select>
          </label>
          <input type="file" accept="image/*" onChange={onFileChange} disabled={grading || !isFirebaseConfigured} />
        </div>

        {grading && <p>Grading worksheet...</p>}

        {gradeResult && (
          <div>
            <span
              style={{
                display: "inline-block",
                padding: "4px 12px",
                borderRadius: 999,
                fontWeight: 600,
                background: gradeResult.engine === "on-device" ? "#d1fae5" : "#dbeafe",
              }}
            >
              {gradeResult.engine === "on-device"
                ? `⚡ On-device · ${gradeResult.modelUsed} · $0 · 0 MB`
                : `☁️ Cloud · ${gradeResult.modelUsed}`}
              {" · "}
              {gradeResult.latencyMs} ms
            </span>
            <p style={{ fontWeight: 700, marginTop: 10 }}>
              Student: {gradeResult.payload.studentName || "(unreadable)"} · Score: {gradeResult.score}/
              {gradeResult.maxScore}
            </p>
            <ul style={{ paddingLeft: 18 }}>
              {gradeResult.payload.answers.map((a) => (
                <li key={a.id} style={{ background: a.confidence !== "high" ? "#fef3c7" : "transparent", padding: "2px 6px" }}>
                  Q{a.id}: <strong>{a.studentAnswer || "—"}</strong> {a.correct ? "✅" : "❌"} ({a.confidence})
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <section style={{ border: "1px solid #e5e7eb", borderRadius: 12, padding: 16, marginTop: 16 }}>
        <h2>2. Parent Report + Translation (Cloud ONLY_IN_CLOUD)</h2>
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <select value={lang} onChange={(e) => setLang(e.target.value)}>
            {LANGUAGES.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
          <button onClick={onRunReport} disabled={reportBusy || !isFirebaseConfigured}>
            {reportBusy ? "Generating..." : "Generate Parent Report"}
          </button>
        </div>
        {translatedReport && (
          <pre style={{ whiteSpace: "pre-wrap", background: "#f9fafb", padding: 12, borderRadius: 8, marginTop: 12 }}>
            {translatedReport}
          </pre>
        )}
      </section>

      {error && (
        <p style={{ color: "#b91c1c", marginTop: 16 }}>
          <strong>Error:</strong> {error}
        </p>
      )}
    </main>
  );
}
