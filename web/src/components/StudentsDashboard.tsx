import { useMemo, useState } from "react";
import { Cloud, Cpu, ExternalLink, FileCheck2, Languages, Minus, Pencil, Plus, Search, Trash2, TrendingDown, TrendingUp } from "lucide-react";
import Avatar from "./Avatar";
import { LineChart, Sparkline } from "./charts";
import { fmtDate, perf, STATUS_LABEL, type Status } from "../lib/perf";
import type { ReportRecord, StudentRecord, Submission } from "../lib/data";

interface Props {
  students: StudentRecord[];
  subs: Submission[];
  reports: ReportRecord[];
  skills: Record<string, string>;
  selectedId: string;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onEdit: (s: StudentRecord) => void;
  onRemove: (s: StudentRecord) => void;
  onGrade: () => void;
  onReport: (s: StudentRecord) => void;
}

type Filter = "all" | "help" | "track" | "new";
type Sort = "attention" | "name" | "best";

const statusClass: Record<Status, string> = { new: "", help: "pill-warn", up: "pill-local", down: "pill-warn", steady: "pill-cloud" };

function Trend({ delta, status, count }: { delta: number; status: Status; count: number }) {
  if (status === "new" || count < 2) return <span className="trend flat">{status === "new" ? "–" : ""}</span>;
  if (delta >= 3) return <span className="trend up"><TrendingUp size={13} /> +{delta}</span>;
  if (delta <= -3) return <span className="trend down"><TrendingDown size={13} /> {delta}</span>;
  return <span className="trend flat"><Minus size={13} /> {delta === 0 ? "0" : delta > 0 ? `+${delta}` : delta}</span>;
}

export default function StudentsDashboard({ students, subs, reports, skills, selectedId, onSelect, onAdd, onEdit, onRemove, onGrade, onReport }: Props) {
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("attention");
  const [confirmDel, setConfirmDel] = useState(false);

  const rows = useMemo(() => {
    const list = students
      .map((s) => ({ s, p: perf(s) }))
      .filter(({ s, p }) => {
        if (q && !`${s.firstName} ${s.lastName}`.toLowerCase().includes(q.toLowerCase())) return false;
        if (filter === "help") return p.status === "help" || p.status === "down";
        if (filter === "track") return p.status === "steady" || p.status === "up";
        if (filter === "new") return p.status === "new";
        return true;
      });
    const rank = (st: Status) => ({ help: 0, down: 1, new: 2, steady: 3, up: 4 })[st];
    list.sort((a, b) =>
      sort === "name"
        ? a.s.firstName.localeCompare(b.s.firstName)
        : sort === "best"
          ? (b.p.latest ?? -1) - (a.p.latest ?? -1)
          : rank(a.p.status) - rank(b.p.status) || (a.p.latest ?? 101) - (b.p.latest ?? 101)
    );
    return list;
  }, [students, q, filter, sort]);

  const counts = useMemo(() => {
    const c = { all: students.length, help: 0, track: 0, new: 0 };
    for (const s of students) {
      const st = perf(s).status;
      if (st === "help" || st === "down") c.help++;
      else if (st === "new") c.new++;
      else c.track++;
    }
    return c;
  }, [students]);

  const sel = students.find((s) => s.id === selectedId) ?? students[0];
  const sp = sel ? perf(sel) : null;
  const history = useMemo(() => {
    if (!sel) return [];
    const mine = subs.filter((x) => x.studentId === sel.id).sort((a, b) => b.gradedAt - a.gradedAt);
    if (mine.length > 0) return mine.map((x) => ({ key: `${x.gradedAt}-${x.title}`, when: fmtDate(x.gradedAt), title: x.title, score: `${x.score}/${x.maxScore}`, pct: x.pct, engine: x.engine }));
    return [...sel.quizHistory].reverse().map((h, i) => ({ key: `${h.label}-${i}`, when: h.label, title: "Assessment", score: "", pct: h.pct, engine: undefined as "on-device" | "cloud" | undefined }));
  }, [sel, subs]);
  const sentReports = sel ? reports.filter((r) => r.studentId === sel.id) : [];

  return (
    <section className="sd">
      <div className="sd-toolbar">
        <label className="sd-search">
          <Search size={15} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search students" aria-label="Search students" />
        </label>
        <div className="nav-pills" role="group" aria-label="Filter">
          {([["all", "All"], ["help", "Needs help"], ["track", "On track"], ["new", "New"]] as Array<[Filter, string]>).map(([k, label]) => (
            <button key={k} className={`nav-pill ${filter === k ? "active" : ""}`} onClick={() => setFilter(k)}>
              {label} <span className="chip-n">{counts[k]}</span>
            </button>
          ))}
        </div>
        <select className="select" value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort">
          <option value="attention">Needs attention first</option>
          <option value="best">Best first</option>
          <option value="name">Name A–Z</option>
        </select>
        <button className="btn btn-primary" onClick={onAdd}><Plus size={15} /> Add student</button>
      </div>

      <div className="sd-layout">
        <div className="sd-grid">
          {rows.length === 0 && <div className="card empty" style={{ gridColumn: "1 / -1" }}><strong>No students found</strong></div>}
          {rows.map(({ s, p }) => (
            <button key={s.id} className={`sd-card ${s.id === sel?.id ? "on" : ""}`} onClick={() => { onSelect(s.id); setConfirmDel(false); }}>
              <div className="sd-card-top">
                <Avatar s={s} size={52} />
                <div className="sd-card-name">
                  <strong>{s.firstName} {s.lastName}</strong>
                  <span>{s.parentLanguage}</span>
                </div>
              </div>
              <div className="sd-card-mid">
                <div className="sd-pct">{p.latest === undefined ? "–" : `${p.latest}%`}</div>
                <Sparkline values={p.vals} color={p.status === "help" || p.status === "down" ? "#b45309" : "#0d7a5f"} />
              </div>
              <div className="sd-card-bot">
                <span className={`pill ${statusClass[p.status]}`}>{STATUS_LABEL[p.status]}</span>
                <Trend delta={p.delta} status={p.status} count={p.count} />
              </div>
            </button>
          ))}
        </div>

        {sel && sp && (
          <aside className="sd-detail card">
            <div className="sd-head">
              <Avatar s={sel} size={72} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <h2 className="card-title">{sel.firstName} {sel.lastName}</h2>
                <p className="card-desc">{sel.parentLanguage}</p>
              </div>
              <div className="sd-tools">
                <button className="gw-icon" onClick={() => onEdit(sel)} aria-label="Edit student"><Pencil size={15} /></button>
                {confirmDel ? (
                  <button className="btn btn-secondary sd-del" onClick={() => { onRemove(sel); setConfirmDel(false); }}>Remove?</button>
                ) : (
                  <button className="gw-icon" onClick={() => setConfirmDel(true)} aria-label="Remove student"><Trash2 size={15} /></button>
                )}
              </div>
            </div>

            <div className="sd-kpis">
              <div><span>Latest</span><strong>{sp.latest === undefined ? "–" : `${sp.latest}%`}</strong></div>
              <div><span>Change</span><strong><Trend delta={sp.delta} status={sp.status} count={sp.count} /></strong></div>
              <div><span>Average</span><strong>{sp.avg === undefined ? "–" : `${sp.avg}%`}</strong></div>
              <div><span>Pages</span><strong>{sp.count}</strong></div>
            </div>

            <div className="controls">
              <button className="btn btn-primary" onClick={onGrade}><FileCheck2 size={15} /> Grade</button>
              <button className="btn btn-emerald" onClick={() => onReport(sel)} disabled={sp.count === 0}><Languages size={15} /> Parent report</button>
            </div>

            {sp.count === 0 ? (
              <p className="card-desc">No grades yet.</p>
            ) : (
              <>
                <div className="sd-block">
                  <h4>Progress</h4>
                  <LineChart points={sel.quizHistory.map((h) => ({ label: h.label, value: h.pct }))} />
                </div>

                {Object.keys(sel.skillScores).length > 0 && (
                  <div className="sd-block">
                    <h4>Skills</h4>
                    {Object.entries(sel.skillScores).map(([code, pct]) => (
                      <div key={code} className="skill-row">
                        <div className="skill-top"><span><strong>{code}</strong>{skills[code] ? ` · ${skills[code]}` : ""}</span><span>{pct}%</span></div>
                        <div className="skill-track"><div className="skill-fill" style={{ width: `${pct}%`, background: pct < 65 ? "#b45309" : "#0d7a5f" }} /></div>
                      </div>
                    ))}
                  </div>
                )}

                {sel.recentMistakes.length > 0 && (
                  <div className="sd-block">
                    <h4>Practice next</h4>
                    <div className="answers-list">
                      {sel.recentMistakes.map((m) => (
                        <div key={m.id} className="answer-row low-conf">
                          <span><strong>{m.id}</strong> · wrote <strong>{m.got || "blank"}</strong>, expected {m.expected}</span>
                          <span className="card-desc">{m.skillCode}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="sd-block">
                  <h4>History</h4>
                  <div className="answers-list">
                    {history.map((h) => (
                      <div key={h.key} className="answer-row">
                        <span>{h.when} · {h.title}</span>
                        <span className="answer-meta">
                          {h.engine === "on-device" ? <Cpu size={13} /> : h.engine === "cloud" ? <Cloud size={13} /> : null}
                          <strong>{h.score ? `${h.score} · ` : ""}{h.pct}%</strong>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}

            <div className="sd-block">
              <h4>Reports sent <span className="chip-n">{sentReports.length}</span></h4>
              {sentReports.length === 0 ? (
                <p className="card-desc">None yet.</p>
              ) : (
                <div className="answers-list">
                  {sentReports.map((r) => (
                    <div key={r.createdAt} className="answer-row">
                      <span>{fmtDate(r.createdAt)} · {r.language}</span>
                      <a className="gw-icon" href={r.shareUrl} target="_blank" rel="noreferrer" aria-label="Open report"><ExternalLink size={14} /></a>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>
    </section>
  );
}
