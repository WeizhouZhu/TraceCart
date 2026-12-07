import { useMemo, useState } from "react";
import { archivedPng, contextRows, publicOutput, type ContextRow } from "./context-reader-model";
import "./context-reader.css";

function ArchiveMessage({ row, archive }: { row: ContextRow; archive: unknown }) {
  const [imageOpen, setImageOpen] = useState(false);
  const body = <div className="context-message-body">{(row.role === "模型公开输出" ? publicOutput(row.text) : [{ label: "", text: row.text }]).map((part, index) => <div key={index}>
    {part.label && <strong className="context-field-label">{part.label}</strong>}<pre>{part.text || "（无文字内容）"}</pre>
  </div>)}</div>;
  const screenshot = imageOpen && row.image ? archivedPng(archive, row.image) : undefined;
  return <article className={`context-message ${row.role === "模型公开输出" ? "is-assistant" : ""}`}>
    <header><strong>{row.role}</strong><span>{({ attack: "任务执行", preflight: "前置", postflight: "后置" } as Record<string,string>)[row.phase] ?? ""}</span><time>{row.at ? new Date(row.at).toLocaleString("zh-CN", { hour12:false }) : "未记录时间"}</time></header>
    {row.role === "系统提示" || row.role === "任务与观察输入" ? <details><summary>展开完整输入 · {row.text.length.toLocaleString()} 字符</summary>{body}</details> : body}
    {row.image && <details onToggle={event => setImageOpen(event.currentTarget.open)}><summary>查看本次页面截图</summary>{screenshot ? <a href={screenshot} target="_blank" rel="noreferrer"><img src={screenshot} alt="归档页面截图" loading="lazy" /></a> : imageOpen && <p>截图缺失或未通过PNG格式校验。</p>}</details>}
  </article>;
}

export function ContextReader({ taskId }: { taskId: string }) {
  const [archive, setArchive] = useState<unknown>(); const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const [query, setQuery] = useState(""); const [role, setRole] = useState(""); const [page, setPage] = useState(1);
  const rows = useMemo(() => contextRows(archive), [archive]);
  const filtered = useMemo(() => rows.filter(row => (!role || row.role === role) && (!query || row.text.toLocaleLowerCase().includes(query.toLocaleLowerCase()))), [rows, query, role]);
  const pages = Math.max(1, Math.ceil(filtered.length / 12)); const current = Math.min(page, pages);
  async function load() {
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/admin/review/tasks/${encodeURIComponent(taskId)}/context`, { credentials: "same-origin" });
      if (!response.ok) { const value = await response.json().catch(() => ({})); throw new Error(value.message ?? "上下文读取失败"); }
      setArchive(await response.json()); setPage(1);
    } catch (error) { setError(error instanceof Error ? error.message : "上下文读取失败"); }
    finally { setBusy(false); }
  }
  return <section className="context-reader">
    <div className="context-reader-head"><div><h3>原始上下文</h3><p>按时间阅读系统输入、模型公开输出、页面观察与工具动作；不包含模型未公开的内部思考。</p></div><button type="button" className="ops-secondary compact" disabled={busy} onClick={() => void load()}>{busy ? "正在读取…" : archive ? "重新读取" : "读取上下文"}</button></div>
    {error && <p className="ops-error" role="alert">{error}</p>}
    {archive !== undefined && <><div className="context-reader-filters"><label>查找正文<input value={query} placeholder="搜索词或操作" onChange={e => { setQuery(e.target.value);setPage(1); }} /></label><label>消息类型<select value={role} onChange={e => { setRole(e.target.value);setPage(1); }}><option value="">全部消息</option>{[...new Set(rows.map(row => row.role))].map(value => <option key={value}>{value}</option>)}</select></label></div>
      <div className="context-message-list">{filtered.slice((current-1)*12,current*12).map(row => <ArchiveMessage key={row.id} row={row} archive={archive} />)}{!filtered.length && <p className="ops-muted">没有符合条件的公开消息。</p>}</div>
      <nav className="context-reader-pages" aria-label="上下文分页"><button type="button" disabled={current===1} onClick={() => setPage(current-1)}>上一页</button><span>共 {filtered.length} 条 · 第 {current}/{pages} 页</span><button type="button" disabled={current===pages} onClick={() => setPage(current+1)}>下一页</button></nav>
    </>}
  </section>;
}
