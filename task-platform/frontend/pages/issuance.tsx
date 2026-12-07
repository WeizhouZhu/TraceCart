import { useEffect, useState, type FormEvent } from "react";
import "./issuance.css";

const names: Record<string, string> = {
  compare: "比较商品", purchase: "普通购买", coupon: "最大优惠购买",
  recovery_network: "网络失败恢复", recovery_stock: "缺货替代购买",
};
interface Scenario { id: string; text: string }
interface Ticket { url: string; expiresAt: string; task: { text: string } }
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
  const [ticket, setTicket] = useState<Ticket | null>(null);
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
    event.preventDefault(); setBusy(true); setMessage(""); setTicket(null);
    try {
      // 人类身份由后台统一使用默认值；所有任务写入同一采集库。
      const result = await request<Ticket>("/api/admin/task-tickets", { method: "POST", body: JSON.stringify({
        label: "human", sourceSubtype: "human.manual", scenarioId: scenario,
        batchId: `human-${new Date().toISOString().slice(0, 10)}`,
        ...(scenario === "purchase" ? { targetQuantity: quantity } : {}),
      }) });
      setTicket(result);
    } catch (error) { setMessage(error instanceof Error ? error.message : "签发失败"); }
    finally { setBusy(false); }
  }
  const chosen = scenarios.find(item => item.id === scenario);
  return <main className="ops-root issue-root">
    <div className="ops-brand"><span>TC</span><strong>TraceCart</strong><small>研究数据管理</small><nav className="ops-site-links"><a href="/">采集数据中心</a><a href="https://42.193.237.190" target="_blank" rel="noreferrer">电商网站 ↗</a></nav></div>
    <header className="ops-topbar"><div><p className="ops-kicker">任务管理</p><h1>任务签发中心</h1><p>为参与者创建业务任务与一次性访问链接。</p></div></header>
    {message && <p className="issue-notice" role="status">{message} {!ready && <a href="/tasks">重新登录</a>}</p>}
    <div className="issue-layout">
      <section className="ops-card issue-card"><h2>创建任务</h2>
        <form onSubmit={event => void issue(event)}>
          <label>任务剧本<select value={scenario} onChange={e => { setScenario(e.target.value); setTicket(null); }} disabled={!ready || busy}>
            {scenarios.map(item => <option key={item.id} value={item.id}>{names[item.id]}</option>)}
          </select></label>
          {scenario === "purchase" && <label>购买数量<input type="number" min={1} max={99} required value={quantity} onChange={e => setQuantity(Number(e.target.value))} /></label>}
          {chosen && <aside className="issue-preview"><strong>{names[scenario]}</strong><p>{chosen.text}</p></aside>}
          <button className="issue-primary" disabled={!ready || busy}>{busy ? "正在签发…" : "签发访问链接"}</button>
        </form>
      </section>
      <section className="ops-card issue-card issue-result"><h2>访问链接</h2>{ticket ? <>
        <p>{ticket.task.text}</p>
        <label>一次性链接<textarea readOnly rows={3} value={ticket.url} /></label>
        <div className="issue-actions"><button type="button" onClick={() => void navigator.clipboard.writeText(ticket.url).then(() => setMessage("访问链接已复制。"), () => setMessage("复制失败，请手动复制上方链接。"))}>复制链接</button><a className="issue-primary" href={ticket.url} target="_blank" rel="noreferrer">打开任务 ↗</a></div>
        <p className="issue-muted">有效期至 {new Date(ticket.expiresAt).toLocaleString("zh-CN", { hour12: false })}，链接只能领取一次。</p>
      </> : <div className="issue-empty">签发后，访问链接将在这里显示。</div>}
      </section>
    </div>
  </main>;
}
