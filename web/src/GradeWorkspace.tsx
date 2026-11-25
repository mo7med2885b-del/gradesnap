import { useEffect, useMemo, useRef, useState } from "react";
import { InferenceMode } from "firebase/ai";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Cloud,
  Cpu,
  ImagePlus,
  ListChecks,
  Loader2,
  MinusCircle,
  Plus,
  RotateCcw,
  Save,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { ensureGuestAuth } from "./firebase";
import {
  gradeEssayOrOpenEndedPhoto,
  gradeWorksheetPhoto,
  withRetry,
  type AnswerKeyQuestion,
  type EssayGradeResult,
  type GradeResult,
  type QuestionType,
} from "./hybridAi";

export interface SaveEntry {
  studentId: string;
  kind: "quiz" | "essay";
  quiz?: GradeResult;
  essay?: EssayGradeResult;
}

interface Item {
  id: string;
  file: File;
  url: string;
  status: "queued" | "reading" | "done" | "failed";
  startedAt?: number;
  finishedAt?: number;
  quiz?: GradeResult;
  essay?: EssayGradeResult;
  error?: string;
  studentId?: string;
  saved?: boolean;
}

interface Props {
  students: Array<{ id: string; firstName: string; lastName: string }>;
  answerKey: AnswerKeyQuestion[];
  setAnswerKey: (k: AnswerKeyQuestion[]) => void;
  nanoReady: boolean;
  isSample: boolean;
  onGraded: (engine: "on-device" | "cloud") => void;
  onSave: (entries: SaveEntry[]) => void;
}

/** Finds the one roster student whose first name appears in the name read from the page. */
function matchStudent(name: string | undefined, students: Props["students"]): string | undefined {
  // Ignore accents and case, so "Chloé" on the page matches "Chloe" in the class.
  const plain = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
  const n = plain(name ?? "");
  if (n.length < 2) return undefined;
  const hits = students.filter((s) => s.firstName.length >= 2 && n.includes(plain(s.firstName)));
  return hits.length === 1 ? hits[0].id : undefined;
}

const fmt = (ms: number) => `${Math.max(0, Math.round(ms / 1000))}s`;

/** Short, readable reason from a long SDK error (the full text stays in the tooltip). */
function friendlyError(msg: string): string {
  const code = /\[(\d{3})\s*\]/.exec(msg)?.[1];
  if (code === "429") return "Too many requests. Retry in a moment.";
  if (code === "503" || code === "500") return "AI is busy. Retry.";
  if (code === "401" || code === "403") return "Not allowed. Check sign-in / App Check.";
  if (/blocked|safety/i.test(msg)) return "The model declined this image.";
  return msg.length > 110 ? `${msg.slice(0, 110)}…` : msg;
}

export default function GradeWorkspace({ students, answerKey, setAnswerKey, nanoReady, isSample, onGraded, onSave }: Props) {
  const [kind, setKind] = useState<"quiz" | "essay">("quiz");
  const [engine, setEngine] = useState<"auto" | "cloud">("auto");
  const [items, setItems] = useState<Item[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [rubric, setRubric] = useState("");
  const [dragging, setDragging] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  const inputRef = useRef<HTMLInputElement | null>(null);
  const queueRef = useRef<string[]>([]);
  const runningRef = useRef(0);
  const itemsRef = useRef<Item[]>([]);
  itemsRef.current = items;
  const cfgRef = useRef({ kind, engine, nanoReady, answerKey, rubric, students });
  cfgRef.current = { kind, engine, nanoReady, answerKey, rubric, students };

  const patch = (id: string, p: Partial<Item>) => setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...p } : it)));

  const busy = items.some((i) => i.status === "queued" || i.status === "reading");
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [busy]);

  useEffect(() => () => itemsRef.current.forEach((i) => URL.revokeObjectURL(i.url)), []);

  async function processItem(id: string) {
    const it = itemsRef.current.find((x) => x.id === id);
    if (!it) return;
    const cfg = cfgRef.current;
    patch(id, { status: "reading", startedAt: Date.now() });
    try {
      await ensureGuestAuth();
      if (cfg.kind === "essay") {
        const essay = await withRetry(() => gradeEssayOrOpenEndedPhoto(it.file, cfg.rubric));
        patch(id, { status: "done", finishedAt: Date.now(), essay, studentId: matchStudent(essay.studentName, cfg.students) });
        onGraded("cloud");
      } else {
        const quiz = await withRetry(() =>
          gradeWorksheetPhoto(it.file, cfg.engine === "cloud" ? InferenceMode.ONLY_IN_CLOUD : InferenceMode.PREFER_ON_DEVICE, cfg.answerKey)
        );
        patch(id, { status: "done", finishedAt: Date.now(), quiz, studentId: matchStudent(quiz.payload.studentName, cfg.students) });
        onGraded(quiz.engine);
      }
    } catch (e) {
      patch(id, { status: "failed", finishedAt: Date.now(), error: e instanceof Error ? e.message : String(e) });
    }
  }

  // Nano reads one page at a time on a phone or laptop; the cloud can take several at once.
  function pump() {
    const c = cfgRef.current;
    const limit = c.kind === "quiz" && c.engine === "auto" && c.nanoReady ? 1 : 2; // free-tier cloud allows only a few requests per minute
    while (runningRef.current < limit && queueRef.current.length > 0) {
      const id = queueRef.current.shift()!;
      runningRef.current += 1;
      void processItem(id).finally(() => {
        runningRef.current -= 1;
        pump();
      });
    }
  }

  function addFiles(files: File[]) {
    const images = files.filter((f) => f.type.startsWith("image/"));
    if (images.length === 0) return;
    const fresh: Item[] = images.map((file) => ({
      id: crypto.randomUUID(),
      file,
      url: URL.createObjectURL(file),
      status: "queued",
    }));
    // Make the items visible to the worker right away (state only catches up on the next render).
    itemsRef.current = [...itemsRef.current, ...fresh];
    setItems((prev) => [...prev, ...fresh]);
    queueRef.current.push(...fresh.map((f) => f.id));
    setNow(Date.now());
    pump();
  }

  async function addSamples() {
    const names = students.slice(0, 3).map((s, i) => `sample-s${String(i + 1).padStart(2, "0")}-${s.firstName.toLowerCase()}.jpg`);
    const files: File[] = [];
    for (const n of names) {
      const r = await fetch(`/samples/${n}`);
      if (r.ok) files.push(new File([await r.blob()], n, { type: "image/jpeg" }));
    }
    addFiles(files);
  }

  function retry(id: string) {
    itemsRef.current = itemsRef.current.map((i) => (i.id === id ? { ...i, status: "queued" as const } : i));
    patch(id, { status: "queued", error: undefined, quiz: undefined, essay: undefined });
    queueRef.current.push(id);
    pump();
  }

  function remove(id: string) {
    queueRef.current = queueRef.current.filter((q) => q !== id);
    const it = items.find((i) => i.id === id);
    if (it) URL.revokeObjectURL(it.url);
    setItems((prev) => prev.filter((i) => i.id !== id));
    if (openId === id) setOpenId(null);
  }

  const done = items.filter((i) => i.status === "done" || i.status === "failed").length;
  const finished = items.filter((i) => i.finishedAt && i.startedAt);
  const avgMs = finished.length ? finished.reduce((s, i) => s + (i.finishedAt! - i.startedAt!), 0) / finished.length : 0;
  const remaining = items.filter((i) => i.status === "queued" || i.status === "reading").length;
  const startedAll = Math.min(...items.map((i) => i.startedAt ?? Infinity));
  const elapsed = isFinite(startedAll) ? now - startedAll : 0;
  const readingNow = items.find((i) => i.status === "reading");
  const est = avgMs || (engine === "cloud" || !nanoReady ? 8000 : 25000); // first page: a rough guess, refined as pages finish
  const progress = items.length ? ((done + (readingNow?.startedAt ? Math.min(0.9, (now - readingNow.startedAt) / est) : 0)) / items.length) * 100 : 0;

  const savable = items.filter((i) => i.status === "done" && !i.saved);
  const ready = savable.filter((i) => i.studentId);
  const missing = savable.length - ready.length;

  function save() {
    const entries: SaveEntry[] = ready.map((i) => ({ studentId: i.studentId!, kind: i.quiz ? "quiz" : "essay", quiz: i.quiz, essay: i.essay }));
    onSave(entries);
    const ids = new Set(ready.map((i) => i.id));
    setItems((prev) => prev.map((i) => (ids.has(i.id) ? { ...i, saved: true } : i)));
    setToast(`Saved ${entries.length} ${entries.length === 1 ? "page" : "pages"}`);
    setTimeout(() => setToast(null), 2500);
  }

  const open = items.find((i) => i.id === openId) ?? null;
  const nameOf = useMemo(() => new Map(students.map((s) => [s.id, `${s.firstName} ${s.lastName}`.trim()])), [students]);

  return (
    <section className="gw">
      <div className="gw-bar">
        <div className="nav-pills">
          <button className={`nav-pill ${kind === "quiz" ? "active" : ""}`} onClick={() => setKind("quiz")}>Worksheet</button>
          <button className={`nav-pill ${kind === "essay" ? "active" : ""}`} onClick={() => setKind("essay")}>Essay</button>
        </div>
        {kind === "quiz" && (
          <div className="nav-pills" title="Where pages are read">
            <button className={`nav-pill ${engine === "auto" ? "active" : ""}`} onClick={() => setEngine("auto")}><Cpu size={14} /> Auto</button>
            <button className={`nav-pill ${engine === "cloud" ? "active" : ""}`} onClick={() => setEngine("cloud")}><Cloud size={14} /> Cloud</button>
          </div>
        )}
        {kind === "quiz" && (
          <button className="btn btn-secondary" onClick={() => setShowKey((v) => !v)}>
            <ListChecks size={15} /> Answer key
          </button>
        )}
        {kind === "essay" && (
          <input className="select gw-rubric" value={rubric} onChange={(e) => setRubric(e.target.value)} placeholder="Topic or rubric (optional)" />
        )}
      </div>

      {kind === "quiz" && showKey && <KeyEditor answerKey={answerKey} setAnswerKey={setAnswerKey} />}

      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          addFiles(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      <div
        className={`upload-zone gw-drop ${dragging ? "drag" : ""}`}
        role="button"
        tabIndex={0}
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && inputRef.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); addFiles(Array.from(e.dataTransfer.files)); }}
      >
        <ImagePlus size={28} />
        <strong>{items.length ? "Add more photos" : "Add photos"}</strong>
        <span className="card-desc">Drop or choose one or many</span>
        {isSample && kind === "quiz" && (
          <button className="btn btn-secondary" onClick={(e) => { e.stopPropagation(); void addSamples(); }}>
            Try 3 sample sheets
          </button>
        )}
      </div>

      {items.length > 0 && (
        <>
          <div className="gw-progress card-flat">
            <div className="gw-progress-top">
              <strong>{busy ? `Reading ${Math.min(done + 1, items.length)} of ${items.length}` : `${items.filter((i) => i.status === "done").length} of ${items.length} graded`}</strong>
              <span className="gw-time">
                <Clock size={13} /> {fmt(elapsed)}
                {busy && avgMs > 0 && <> · ~{fmt(Math.max(2000, avgMs * remaining - (readingNow?.startedAt ? now - readingNow.startedAt : 0)))} left</>}
              </span>
            </div>
            <div className="gw-bar-track"><div className="gw-bar-fill" style={{ width: `${busy ? Math.max(4, progress) : 100}%` }} /></div>
          </div>

          <div className="gw-grid">
            {items.map((it, idx) => {
              const r = it.quiz ?? it.essay;
              const score = it.quiz ? `${it.quiz.score}/${it.quiz.maxScore}` : it.essay ? `${it.essay.score}/${it.essay.maxScore}` : "";
              const eng = it.quiz?.engine ?? (it.essay ? "cloud" : undefined);
              return (
                <div key={it.id} className={`gw-card ${it.status} ${openId === it.id ? "open" : ""}`}>
                  <button className="gw-thumb" onClick={() => it.status === "done" && setOpenId(openId === it.id ? null : it.id)} aria-label={`Page ${idx + 1}`}>
                    <img src={it.url} alt={`Page ${idx + 1}`} />
                    {it.status === "reading" && <span className="gw-scan" />}
                    {it.status === "queued" && <span className="gw-shade"><Clock size={18} /></span>}
                    {it.status === "failed" && <span className="gw-shade gw-fail"><XCircle size={22} /></span>}
                    {r && (
                      <span className="gw-score">
                        {eng === "on-device" ? <Cpu size={11} /> : <Cloud size={11} />} {score}
                      </span>
                    )}
                    {it.saved && <span className="gw-saved"><Check size={12} /></span>}
                  </button>
                  <div className="gw-meta">
                    {it.status === "done" ? (
                      <select
                        className={`select gw-pick ${it.studentId ? "" : "need"}`}
                        value={it.studentId ?? ""}
                        onChange={(e) => patch(it.id, { studentId: e.target.value || undefined, saved: false })}
                        aria-label="Student"
                      >
                        <option value="">Choose student</option>
                        {students.map((s) => (
                          <option key={s.id} value={s.id}>{s.firstName} {s.lastName}</option>
                        ))}
                      </select>
                    ) : (
                      <span className="gw-state">
                        {it.status === "reading" && <><Loader2 size={13} className="spin" /> Reading… {it.startedAt ? fmt(now - it.startedAt) : ""}</>}
                        {it.status === "queued" && "Waiting"}
                        {it.status === "failed" && "Failed"}
                      </span>
                    )}
                    <span className="gw-actions">
                      {it.status === "failed" && <button className="gw-icon" onClick={() => retry(it.id)} aria-label="Retry"><RotateCcw size={14} /></button>}
                      <button className="gw-icon" onClick={() => remove(it.id)} aria-label="Remove"><X size={14} /></button>
                    </span>
                  </div>
                  {it.status === "failed" && it.error && <div className="gw-error" title={it.error}>{friendlyError(it.error)}</div>}
                  {it.quiz?.escalation && <div className="gw-note"><Cloud size={11} /> {it.quiz.escalation}</div>}
                </div>
              );
            })}
          </div>

          {open && <Detail item={open} name={open.studentId ? nameOf.get(open.studentId) : undefined} />}

          <div className="gw-save">
            <span className="card-desc">{missing > 0 ? `${missing} ${missing === 1 ? "page needs" : "pages need"} a student` : ""}</span>
            <button className="btn btn-primary" disabled={ready.length === 0 || busy} onClick={save}>
              <Save size={15} /> Save {ready.length > 0 ? ready.length : ""}
            </button>
          </div>
        </>
      )}
      {toast && <div className="gw-toast"><CheckCircle2 size={16} /> {toast}</div>}
    </section>
  );
}

function Detail({ item, name }: { item: Item; name?: string }) {
  if (item.essay) {
    const e = item.essay;
    return (
      <div className="card gw-detail">
        <div className="card-header">
          <strong>{name ?? e.studentName ?? "Essay"} · {e.score}/{e.maxScore}</strong>
          <span className="pill pill-cloud"><Cloud size={13} /> {e.latencyMs} ms</span>
        </div>
        <img className="gw-original" src={item.url} alt="Original page" style={{ width: "100%", maxHeight: 520, objectFit: "contain", borderRadius: 16 }} />
        <div className="report-box">{e.summary}</div>
        <div className="grid-2">
          <div className="stat-card emerald">
            <strong>Strengths</strong>
            {e.strengths.map((s, i) => <div key={i} className="gw-line"><CheckCircle2 size={14} /> {s}</div>)}
          </div>
          <div className="stat-card ink">
            <strong>To improve</strong>
            {e.improvements.map((s, i) => <div key={i} className="gw-line"><AlertTriangle size={14} /> {s}</div>)}
          </div>
        </div>
      </div>
    );
  }
  const q = item.quiz!;
  return (
    <div className="card gw-detail">
      <div className="card-header">
        <strong>{name ?? (q.payload.studentName || "Page")} · {q.score}/{q.maxScore}</strong>
        <span className={`pill ${q.engine === "on-device" ? "pill-local" : "pill-cloud"}`}>
          {q.engine === "on-device" ? <Cpu size={13} /> : <Cloud size={13} />}
          {q.engine === "on-device" ? "On-device · $0" : "Cloud"} · {q.latencyMs} ms
        </span>
      </div>
      <img className="gw-original" src={item.url} alt="Original page" style={{ width: "100%", maxHeight: 520, objectFit: "contain", borderRadius: 16 }} />
      <div className="answers-list">
        {q.payload.answers.map((a) => {
          const low = a.confidence !== "high";
          const partial = a.type === "open" && !a.correct && (a.awardedPoints ?? 0) > 0;
          return (
            <div key={a.id} className={`answer-row ${low ? "low-conf" : ""}`}>
              <span><strong>{a.id}</strong> · {a.studentAnswer || "blank"}{a.feedback ? <span className="card-desc"> · {a.feedback}</span> : null}</span>
              <span className="answer-meta">
                {low && <AlertTriangle size={14} color="#8a4b08" />}
                {a.graded === false ? <MinusCircle size={16} color="#6b7280" /> : a.correct ? <CheckCircle2 size={16} color="#0d7a5f" /> : partial ? <MinusCircle size={16} color="#b45309" /> : <XCircle size={16} color="#dc2626" />}
              </span>
            </div>
          );
        })}
        {q.extraItems?.map((x, i) => (
          <div key={`x${i}`} className="answer-row"><span><strong>{x.label || "Extra"}</strong> · {x.studentAnswer || "blank"}</span><span className="card-desc">not in key</span></div>
        ))}
      </div>
    </div>
  );
}

function KeyEditor({ answerKey, setAnswerKey }: { answerKey: AnswerKeyQuestion[]; setAnswerKey: (k: AnswerKeyQuestion[]) => void }) {
  const set = (i: number, p: Partial<AnswerKeyQuestion>) => setAnswerKey(answerKey.map((q, idx) => (idx === i ? { ...q, ...p } : q)));
  return (
    <div className="card gw-key">
      <div className="card-header">
        <strong>Answer key</strong>
        <button
          className="btn btn-secondary"
          onClick={() => setAnswerKey([...answerKey, { id: String(answerKey.length + 1), prompt: "", correctAnswer: "", points: 1, skillCode: "GEN", type: "exact" }])}
        >
          <Plus size={14} /> Question
        </button>
      </div>
      {answerKey.map((q, i) => (
        <div key={i} className="gw-key-row">
          <input className="select" value={q.id} onChange={(e) => set(i, { id: e.target.value })} aria-label="Question number" />
          <input className="select" value={q.correctAnswer} onChange={(e) => set(i, { correctAnswer: e.target.value })} placeholder={q.type === "open" ? "Model answer" : q.type === "rating" ? "Scale, e.g. 1-5" : "Answer"} aria-label="Answer" />
          <select className="select" value={q.type ?? "exact"} onChange={(e) => set(i, { type: e.target.value as QuestionType })} aria-label="Type">
            <option value="exact">Short answer</option>
            <option value="choice">Multiple choice</option>
            <option value="rating">Rating</option>
            <option value="open">Open answer</option>
          </select>
          <input className="select" value={q.skillCode} onChange={(e) => set(i, { skillCode: e.target.value })} placeholder="Skill" aria-label="Skill" />
          <button className="btn btn-secondary gw-del" onClick={() => setAnswerKey(answerKey.filter((_, idx) => idx !== i))} aria-label="Remove question"><Trash2 size={14} /></button>
        </div>
      ))}
    </div>
  );
}
