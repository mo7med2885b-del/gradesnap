import { useEffect, useState } from "react";
import { Check, X } from "lucide-react";
import { AVATAR_IDS, nextAvatar } from "../lib/avatars";
import type { RosterEntry } from "../lib/data";

const LANGUAGES = ["English", "Arabic", "French", "Swahili", "Hindi", "Spanish", "Portuguese", "Urdu", "Bengali", "Hausa", "Yoruba", "Amharic"];

interface Props {
  /** Student being edited, or undefined to add a new one. */
  initial?: RosterEntry;
  usedAvatars: Array<string | undefined>;
  defaultLanguage: string;
  onSave: (s: RosterEntry, another: boolean) => void;
  onClose: () => void;
}

export default function StudentDialog({ initial, usedAvatars, defaultLanguage, onSave, onClose }: Props) {
  const [first, setFirst] = useState(initial?.firstName ?? "");
  const [last, setLast] = useState(initial?.lastName ?? "");
  const [lang, setLang] = useState(initial?.parentLanguage ?? defaultLanguage);
  const [avatar, setAvatar] = useState(initial?.avatar ?? nextAvatar(usedAvatars));

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);

  function submit(another: boolean) {
    if (!first.trim()) return;
    onSave({ id: initial?.id ?? `s${Date.now().toString(36)}`, firstName: first.trim(), lastName: last.trim(), parentLanguage: lang, avatar }, another);
    if (another) {
      setFirst("");
      setLast("");
      setAvatar(nextAvatar([...usedAvatars, avatar]));
    }
  }

  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-label={initial ? "Edit student" : "Add student"} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="modal" onSubmit={(e) => { e.preventDefault(); submit(false); }}>
        <div className="card-header">
          <h3 className="card-title">{initial ? "Edit student" : "Add student"}</h3>
          <button type="button" className="gw-icon" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>

        <div className="modal-grid">
          <label className="field">
            <span>First name</span>
            <input className="select" value={first} onChange={(e) => setFirst(e.target.value)} autoFocus placeholder="Amina" />
          </label>
          <label className="field">
            <span>Last name</span>
            <input className="select" value={last} onChange={(e) => setLast(e.target.value)} placeholder="Hassan" />
          </label>
          <label className="field span2">
            <span>Parents read reports in</span>
            <select className="select" value={lang} onChange={(e) => setLang(e.target.value)}>
              {Array.from(new Set([...LANGUAGES, lang])).map((l) => <option key={l}>{l}</option>)}
            </select>
          </label>
        </div>

        <div className="field">
          <span>Picture</span>
          <div className="avatar-pick">
            {AVATAR_IDS.map((a) => (
              <button type="button" key={a} className={`avatar-opt ${avatar === a ? "on" : ""}`} onClick={() => setAvatar(a)} aria-label={`Picture ${a}`} aria-pressed={avatar === a}>
                <img src={`/avatars/${a}.jpg`} alt="" width={56} height={56} />
                {avatar === a && <span className="avatar-check"><Check size={12} /></span>}
              </button>
            ))}
          </div>
        </div>

        <div className="modal-actions">
          {!initial && <button type="button" className="btn btn-secondary" disabled={!first.trim()} onClick={() => submit(true)}>Add another</button>}
          <button type="submit" className="btn btn-primary" disabled={!first.trim()}>{initial ? "Save" : "Add student"}</button>
        </div>
      </form>
    </div>
  );
}
