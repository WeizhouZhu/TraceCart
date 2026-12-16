import { TaskTypeDistribution } from "./task-type-distribution";
import { SourceSankey } from "./source-sankey";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import "../operations.css";
import type { ScenarioSummary } from "../../../contracts/review.ts";
import { jsonRequest } from "./control-api";
import { TaskReviewPanel } from "./task-review";
import {
  Activity,
  Check,
  ClipboardCheck,
  Database,
  Download,
  LoaderCircle,
  LockKeyhole,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Users,
} from "lucide-react";

type Label = "human" | "script" | "ai" | null;
interface Summary {
  generatedAt: string;
  totals: { sessions: number; requests: number; trajectories: number; labeledSessions: number; unlabeledSessions: number };
  labels: { unlabeled: number; human: number; script: number; ai: number };
  subtypes: Record<string, number>;
  subtypeTasks: Record<string, Record<string, number>>;
  taskTypes: Record<string, number>;
  timeRange: { first: string | null; last: string | null };
  recentSessions: Array<{
    sessionId: string;
    sampleId?: string | null;
    label: Label;
    sourceSubtype: string | null;
    taskType: string | null;
    scenarioId: string | null;
    experimentId: string | null;
    nickname: string | null;
    startedAt: string;
    endedAt: string;
    requestCount: number;
    trajectoryCount: number;
  }>;
}
function labelName(label: Label | "unlabeled") {
  return label === null || label === "unlabeled" ? "无标签" : label === "human" ? "人类" : label === "script" ? "脚本" : "智能体";
}
function OpsFrame({ children }: { children: ReactNode }) {
  return (
    <main className="ops-root">
      <div className="ops-brand"><span>TC</span><strong>TraceCart</strong><small>研究数据管理</small><nav className="ops-site-links"><a href="/tasks">任务签发中心</a><a href="https://42.193.237.190" target="_blank" rel="noreferrer">电商网站 ↗</a></nav></div>
      {children}
    </main>
  );
}
function AdminLogin({ onSuccess }: { onSuccess: () => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      await jsonRequest("/api/admin/login", { method: "POST", body: JSON.stringify({ password }) });
      setPassword("");
      onSuccess();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "验证失败");
    } finally {
      setBusy(false);
    }
  }
  return (
    <OpsFrame>
      <section className="ops-auth-card">
        <div className="ops-auth-icon"><LockKeyhole /></div>
        <p className="ops-kicker">管理员访问</p>
        <h1>管理登录</h1>
        <p>请验证管理员身份后继续。</p>
        <form onSubmit={submit}>
          <label><span>管理员密码</span><input autoFocus type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required /></label>
          {message && <div className="ops-error">{message}</div>}
          <button className="ops-primary" disabled={busy || !password}>
            {busy ? <LoaderCircle className="spin" /> : <ShieldCheck />}验证并进入
          </button>
        </form>
      </section>
    </OpsFrame>
  );
}

type CollectionVersion = { version: number; revision: number };
const versionUrl = "/api/admin/data-version";

export function AdminPage() {
  const [auth, setAuth] = useState<"checking" | "guest" | "ready">("checking");
  const [tab, setTab] = useState<"review" | "data">("review");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [summaryError, setSummaryError] = useState("");
  const [scripts, setScripts] = useState<ScenarioSummary[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);

  const [collectionVersion, setCollectionVersion] = useState<CollectionVersion | null>(null);

  async function changeVersion(step: 1 | -1) {
    if (!collectionVersion || busy) return;
    const target = collectionVersion.version + step;
    setBusy(true);
    try {
      const next = await jsonRequest<CollectionVersion>(versionUrl, {
        method: "POST", body: JSON.stringify({ revision: collectionVersion.revision, step }),
      });
      setCollectionVersion(next);
      setMessage(`采集版本已切换至 V${target}，原会话已暂停。请领取新任务继续采集。`);
    } catch (error) {
      try {
        setCollectionVersion(await jsonRequest<CollectionVersion>(versionUrl));
      } catch {
        setCollectionVersion(null);
      }
      setMessage(error instanceof Error ? error.message : "切换采集版本失败");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    document.title = "采集管理 - TraceCart";
    const controller = new AbortController();
    void jsonRequest<{ authenticated: boolean }>("/api/admin/session", { signal: controller.signal })
      .then(() => setAuth("ready"))
      .catch(() => { if (!controller.signal.aborted) setAuth("guest"); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (auth !== "ready") return;
    const controller = new AbortController();
    const reportError = (error: unknown) => {
      if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : "加载失败");
    };
    void jsonRequest<ScenarioSummary[]>("/api/admin/review/scenarios", { signal: controller.signal })
      .then(setScripts).catch(reportError);
    void jsonRequest<CollectionVersion>(versionUrl, { signal: controller.signal })
      .then(next => {
        if (!controller.signal.aborted) {
          setCollectionVersion(current => current && current.revision > next.revision ? current : next);
        }
      }).catch(reportError);
    return () => controller.abort();
  }, [auth, refresh]);

  useEffect(() => {
    if (auth !== "ready" || tab !== "data") return;
    const controller = new AbortController();
    setSummary(null);
    setSummaryError("");
    void jsonRequest<Summary>("/api/admin/summary", { signal: controller.signal })
      .then(setSummary)
      .catch(error => { if (!controller.signal.aborted) setSummaryError(error instanceof Error ? error.message : "统计数据加载失败"); });
    return () => controller.abort();
  }, [auth, tab, refresh]);
  async function createExport() {
    setBusy(true);
    try {
      type ExportResult = {
        jobId?:string;failed?:boolean;done?:number;total?:number;
        archive?: { name: string; url: string; bytes: number };
        files: Array<{ name: string; rows: number }>;
      };
      let result = await jsonRequest<ExportResult>("/api/admin/export", { method: "POST", body: "{}" });
      while(!result.archive) {
        if (!result.jobId || result.failed) throw new Error("归档生成失败，请重试");
        setMessage(result.total ? `正在打包有效会话 ${result.done}/${result.total}` : "正在准备会话归档");
        await new Promise(resolve=>setTimeout(resolve,2000));
        result=await jsonRequest<ExportResult>("/api/admin/export/"+result.jobId);
      }
      const link = document.createElement("a");
      link.href = result.archive.url;
      link.download = result.archive.name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setMessage(`已开始下载有效样本归档 ${result.archive.name}。`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "导出失败");
    } finally {
      setBusy(false);
    }
  }
  async function logout() {
    await jsonRequest("/api/admin/logout", { method: "POST", body: "{}" }).catch(() => undefined);
    setAuth("guest");
    setTab("review");
    setSummary(null);
    setCollectionVersion(null);
    setMessage("");
  }
  if (auth === "checking") return <OpsFrame><div className="ops-loading"><LoaderCircle className="spin" />正在验证管理会话</div></OpsFrame>;
  if (auth === "guest") return <AdminLogin onSuccess={() => setAuth("ready")} />;

  return (
    <OpsFrame>
      <header className="ops-topbar">
        <div><p className="ops-kicker">数据工作台</p><h1>采集数据中心</h1><p>查看已完成采集的样本，统计和导出仅包含有效样本。</p></div>
        <div className="ops-actions">
          <div className="ops-version" role="group" aria-label="全局采集版本">
            <button type="button" aria-label="回退一个采集版本" title="回退一个采集版本"
              disabled={busy || !collectionVersion || collectionVersion.version <= 1}
              onClick={() => void changeVersion(-1)}>−</button>
            <div className="ops-version-value" aria-live="polite">
              <span>采集版本</span>
              <strong>{collectionVersion ? `V${collectionVersion.version}` : "—"}</strong>
            </div>
            <button type="button" aria-label="启用下一采集版本" title="启用下一采集版本"
              disabled={busy || !collectionVersion || collectionVersion.version >= 2147483647}
              onClick={() => void changeVersion(1)}>+</button>
          </div>
          <button onClick={() => { setMessage(""); setRefresh(n => n + 1); }} disabled={busy}><RefreshCw />刷新</button>
          <button onClick={() => void logout()}><LogOut />退出</button>
        </div>
      </header>
      <nav className="ops-tabs" aria-label="管理功能">
        <button className={tab === "review" ? "active" : ""} aria-pressed={tab === "review"} onClick={() => setTab("review")}><ClipboardCheck />任务与采集记录</button>
        <button className={tab === "data" ? "active" : ""} aria-pressed={tab === "data"} onClick={() => setTab("data")}><Database />数据总览与导出</button>
      </nav>
      {message && <div className="ops-notice"><Check />{message}</div>}
      {tab === "review" && <TaskReviewPanel scripts={scripts} initialTaskId="" refresh={refresh} />}
      {tab === "data" && (summaryError ? <div className="ops-error" role="alert">{summaryError}</div> : <DataPanel summary={summary} busy={busy} onExport={createExport} />)}
    </OpsFrame>
  );
}

function Metric({ icon, label, value }: { icon: ReactNode; label: string; value: number }) {
  return <article className="ops-metric"><span>{icon}</span><div><small>{label}</small><strong>{value.toLocaleString()}</strong></div></article>;
}
export function DataPanel({ summary, busy, onExport }: { summary: Summary | null; busy: boolean; onExport: () => void }) {
  if (!summary) return <div className="ops-loading"><LoaderCircle className="spin" />正在读取统计数据</div>;
  return (
    <section className="ops-panel ops-data-panel">
      <div className="ops-data-toolbar"><span className="ops-section-label"><Database size={15} />访问概况</span><button className="ops-primary compact" onClick={onExport} disabled={busy}><Download size={16} />导出数据</button></div>
      <div className="ops-metrics">
        <Metric icon={<Database />} label="会话数量" value={summary.totals.sessions} />
        <Metric icon={<Activity />} label="请求记录" value={summary.totals.requests} />
        <Metric icon={<Users />} label="轨迹事件" value={summary.totals.trajectories} />
      </div>
      <div className="ops-overview-grid">
        <article className="ops-card ops-distribution">
          <div className="ops-card-head"><div><p className="ops-kicker">访问者构成</p><h2>标签分布</h2></div><span className="ops-count-chip">3 类主体</span></div>
          <div className="ops-label-bars">{(["human", "script", "ai"] as const).map((label,index) => {
            const count=summary.labels[label];const percent=summary.totals.sessions ? count/summary.totals.sessions*100 : 0;
            return <div key={label} style={{"--series-color":["#0f9d8a","#4676eb","#8b5bd6"][index]} as React.CSSProperties}><span>{labelName(label)}</span><strong>{count.toLocaleString()}<small>{percent.toFixed(1)}%</small></strong><i><b style={{width:`${percent}%`}} /></i></div>;
          })}</div>
        </article>
        <TaskTypeDistribution taskTypes={summary.taskTypes} subtypeTasks={summary.subtypeTasks} />
      </div>
      <article className="ops-card ops-source-card">
        <div className="ops-card-head"><div><p className="ops-kicker">主体流向</p><h2>主体子类型分布</h2></div><div className="ops-chart-legend"><span className="human">人类</span><span className="script">脚本</span><span className="ai">Agent</span></div></div>
        <SourceSankey labels={summary.labels} subtypes={summary.subtypes} subtypeTasks={summary.subtypeTasks} />
      </article>

    </section>
  );
}

