import { useRef, useState } from "react";
import { Check, Loader2, Plus, RotateCcw, Sparkles, Trash2, X } from "lucide-react";
import { ensureGuestAuth } from "./firebase";
import { draftAnswerKey, withRetry, type AnswerKeyQuestion, type QuestionType } from "./hybridAi";
import { usableKey } from "./lib/keyShape";

interface Props {
  answerKey: AnswerKeyQuestion[];
  /** Where the current key is kept, shown to the teacher. */
  status: string;
  onChange: (key: AnswerKeyQuestion[]) => void;
  onApprove: (key: AnswerKeyQuestion[]) => void;
  onReset?: () => void;
}

export default function KeyEditor({ answerKey, status, onChange, onApprove, onReset }: Props) {
  // An AI draft waits here until the teacher approves it. Grading keeps using the saved key meanwhile.
  const [draft, setDraft] = useState<AnswerKeyQuestion[] | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const rows = draft ?? answerKey;
  const change = draft ? setDraft : onChange;
  const set = (i: number, p: Partial<AnswerKeyQuestion>) => change(rows.map((q, idx) => (idx === i ? { ...q, ...p } : q)));
  const missing = rows.length - usableKey(rows).length;

  function addQuestion() {
    const next = Math.max(0, ...rows.map((q) => parseInt(q.id, 10) || 0)) + 1;
    change([...rows, { id: String(next), prompt: "", correctAnswer: "", points: 1, skillCode: "GEN", type: "exact" }]);
  }

  async function onFiles(files: File[]) {
    if (files.length === 0) return;
    setDrafting(true);
    setError(null);
    try {
      await ensureGuestAuth();
      setDraft(await withRetry(() => draftAnswerKey(files)));
    } catch (e) {
      setError(`Could not draft the key: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setDrafting(false);
    }
  }

  return (
    <div className="card gw-key">
      <div className="card-header">
        <strong>Answer key</strong>
        <span className="gw-key-actions">
          <button className="btn btn-secondary" disabled={drafting} onClick={() => fileRef.current?.click()}>
            {drafting ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />} {drafting ? "Reading the worksheet…" : "Draft with AI"}
          </button>
          <button className="btn btn-secondary" onClick={addQuestion}>
            <Plus size={14} /> Question
          </button>
          {onReset && !draft && (
            <button className="btn btn-secondary" onClick={onReset}>
              <RotateCcw size={14} /> Sample key
            </button>
          )}
        </span>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          void onFiles(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      {draft ? (
        <div className="gw-draft" role="status">
          <strong>AI draft: check every answer.</strong> Pages are not marked with it until you approve.
        </div>
      ) : (
        <span className="card-desc" role="status">{status}. Type the answers, or add a photo of a blank worksheet and check the AI draft.</span>
      )}
      {error && <div className="gw-error">{error}</div>}
      {rows.map((q, i) => (
        <div key={i}>
          {q.prompt && <div className="card-desc gw-key-prompt">{q.prompt}</div>}
          <div className={`gw-key-row ${q.type !== "rating" && !q.correctAnswer.trim() ? "need" : ""}`}>
            <input className="select" value={q.id} onChange={(e) => set(i, { id: e.target.value })} aria-label="Question number" />
            <input className="select gw-key-answer" value={q.correctAnswer} onChange={(e) => set(i, { correctAnswer: e.target.value })} placeholder={q.type === "open" ? "Model answer" : q.type === "rating" ? "Scale, e.g. 1-5" : "Answer"} aria-label="Answer" />
            <select className="select" value={q.type ?? "exact"} onChange={(e) => set(i, { type: e.target.value as QuestionType })} aria-label="Type">
              <option value="exact">Short answer</option>
              <option value="choice">Multiple choice</option>
              <option value="rating">Rating</option>
              <option value="open">Open answer</option>
            </select>
            <input className="select" value={q.skillCode} onChange={(e) => set(i, { skillCode: e.target.value })} placeholder="Skill" aria-label="Skill" />
            <button className="btn btn-secondary gw-del" onClick={() => change(rows.filter((_, idx) => idx !== i))} aria-label="Remove question"><Trash2 size={14} /></button>
          </div>
        </div>
      ))}
      {draft && (
        <div className="gw-key-actions gw-approve">
          {missing > 0 && <span className="card-desc">Fill or remove {missing} empty {missing === 1 ? "answer" : "answers"}</span>}
          <button className="btn btn-secondary" onClick={() => setDraft(null)}>
            <X size={14} /> Discard
          </button>
          <button
            className="btn btn-primary"
            disabled={draft.length === 0 || missing > 0}
            onClick={() => {
              onApprove(draft);
              setDraft(null);
            }}
          >
            <Check size={14} /> Use this key
          </button>
        </div>
      )}
    </div>
  );
}
