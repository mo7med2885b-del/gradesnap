import { useEffect, useState, type ReactNode } from "react";
import { Check, Cloud, Cpu, Loader2 } from "lucide-react";

export function EngineBadge({ onDevice }: { onDevice: boolean }) {
  return (
    <span className={`pill ${onDevice ? "pill-local" : "pill-cloud"}`} style={{ alignSelf: "flex-start" }}>
      {onDevice ? <Cpu size={13} /> : <Cloud size={13} />} {onDevice ? "On this device · $0" : "Cloud"}
    </span>
  );
}

/** Same kind of live progress as grading: what is happening now, step by step, with a timer. */
export function AiProgress({ icon, title, steps, voice = false }: { icon: ReactNode; title: string; steps: string[]; voice?: boolean }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    setSeconds(0);
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [title]);
  // Steps move on while waiting; the last one stays active until the work is really done.
  const step = Math.min(steps.length - 1, Math.floor(seconds / (voice ? 4 : 2)));
  return (
    <div className="ai-progress" role="status">
      <div className="ai-head">
        <span className="ai-icon">{icon}</span>
        <strong>{title}</strong>
        <span className="ai-time">{seconds}s</span>
      </div>
      {voice ? (
        <div className="ai-wave">{Array.from({ length: 40 }, (_, i) => <i key={i} style={{ animationDelay: `${(i % 9) * 0.11}s` }} />)}</div>
      ) : (
        <div className="ai-bar"><i /></div>
      )}
      <ol>
        {steps.map((s, i) => (
          <li key={s} className={i < step ? "done" : i === step ? "now" : ""}>
            <span>{i < step ? <Check size={12} /> : i === step ? <Loader2 size={12} className="spin" /> : null}</span>
            {s}
          </li>
        ))}
      </ol>
    </div>
  );
}
