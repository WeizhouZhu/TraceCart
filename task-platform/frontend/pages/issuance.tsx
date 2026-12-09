import { useEffect, useState, type FormEvent } from "react";
import { MAX_TASK_TICKET_COUNT, type TaskTicket } from "../../../contracts/task";
import "./issuance.css";

const names: Record<string, string> = {
  compare: "比较商品", purchase: "普通购买", coupon: "最大优惠购买",
  recovery_network: "网络失败恢复", recovery_stock: "缺货替代购买",
};
interface Scenario { id: string; text: string }
async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, credentials: "same-origin", headers: {
    ...(init?.body ? { "Content-Type": "application/json" } : {}), ...init?.headers,
  } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.message ?? "请求失败，请确认登录状态后重试。");
  return body as T;
}

/** 人类管理员使用的签发入口；执行主体继续通过既有机器接口领取任务。 */
export function IssuancePage() {
  const [ready, setReady] = useState(false);
  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  const [scenario, setScenario] = useState("compare");
  const [quantity, setQuantity] = useState(1);
  const [count, setCount] = useState("1");
  const [tickets, setTickets] = useState<TaskTicket[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    document.title = "任务签发中心 · TraceCart";
    const controller = new AbortController();
    void request("/api/admin/session", { signal: controller.signal })
      .then(() => request<Scenario[]>("/api/admin/review/scenarios", { signal: controller.signal }))
      .then(items => { setScenarios(items.filter(item => item.id in names)); setReady(true); })
      .catch(error => { if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : "加载失败"); });
    return () => controller.abort();
  }, []);
  async function issue(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      // 人类身份由后台统一使用默认值；所有任务写入同一采集库。
      const result = await request<{ tickets: TaskTicket[] }>("/api/admin/task-tickets", { method: "POST", body: JSON.stringify({
        label: "human", sourceSubtype: "human.manual", scenarioId: scenario,
        batchId: `human-${new Date().toISOString().slice(0, 10)}`,
        count: Number(count),
        ...(scenario === "purchase" ? { targetQuantity: quantity } : {}),
      }) });
      setTickets(result.tickets);
    } catch (error) { setMessage(error instanceof Error ? error.message : "签发失败"); }
    finally { setBusy(false); }
  }
  async function copyLinks(text: string, count: number) {
    try {
      await navigator.clipboard.writeText(text);
      setMessage(count === 1 ? "访问链接已复制。" : `已复制 ${count} 条访问链接。`);
    } catch {
      setMessage("复制失败，请选中链接后手动复制。");
    }
  }
  const chosen = scenarios.find(item => item.id === scenario);
  return <main className="ops-root issue-root">
    <div className="ops-brand"><span>TC</span><strong>TraceCart</strong><small>研究数据管理</small><nav className="ops-site-links"><a href="/">采集数据中心</a><a href="https://42.193.237.190" target="_blank" rel="noreferrer">电商网站 ↗</a></nav></div>
    <header className="ops-topbar"><div><p className="ops-kicker">任务管理</p><h1>任务签发中心</h1><p>为参与者创建业务任务与一次性访问链接。</p></div></header>
    {message && <p className="issue-notice" role="status">{message} {!ready && <a href="/tasks">重新登录</a>}</p>}
    <div className="issue-layout">
      <section className="ops-card issue-card"><h2>创建任务</h2>
        <form onSubmit={event => void issue(event)}>
          <label>任务剧本<select value={scenario} onChange={e => { setScenario(e.target.value); setTickets([]); }} disabled={!ready || busy}>
            {scenarios.map(item => <option key={item.id} value={item.id}>{names[item.id]}</option>)}
          </select></label>
          {scenario === "purchase" && <label>购买数量<input type="number" min={1} max={99} required value={quantity} disabled={!ready || busy} onChange={e => setQuantity(Number(e.target.value))} /></label>}
          <label>签发数量<input type="number" min={1} max={MAX_TASK_TICKET_COUNT} step={1} required value={count} disabled={!ready || busy} onChange={e => setCount(e.target.value)} /></label>
          {chosen && <aside className="issue-preview"><strong>{names[scenario]}</strong><p>{chosen.text}</p></aside>}
          <button className="issue-primary" disabled={!ready || busy}>{busy ? "正在签发…" : "签发访问链接"}</button>
        </form>
      </section>
      <section className="ops-card issue-card issue-result"><h2>访问链接</h2>{tickets.length ? <>
        {tickets.length === 1 && <p>{tickets[0].task.text}</p>}
        {tickets.length > 1 && <div className="issue-actions">
          <span className="issue-muted">已签发 {tickets.length} 条链接</span>
          <button type="button" onClick={() => void copyLinks(tickets.map(ticket => ticket.url).join("\n"), tickets.length)}>复制全部</button>
        </div>}
        <ul className="issue-links">
          {tickets.map((ticket, index) => <li className="issue-link-row" key={ticket.taskInstanceId}>
            <input type="text" readOnly aria-label={`访问链接 ${index + 1}`} value={ticket.url} onFocus={e => e.currentTarget.select()} />
            <button type="button" aria-label={`复制链接 ${index + 1}`} onClick={() => void copyLinks(ticket.url, 1)}>复制</button>
            <a href={ticket.url} target="_blank" rel="noreferrer" aria-label={`打开任务 ${index + 1}`}>打开 ↗</a>
          </li>)}
        </ul>
        <p className="issue-muted">有效期至 {new Date(tickets[0].expiresAt).toLocaleString("zh-CN", { hour12: false })}，每条链接只能领取一次。</p>
      </> : <div className="issue-empty">签发后，访问链接将在这里显示。</div>}
      </section>
    </div>
  </main>;
}
