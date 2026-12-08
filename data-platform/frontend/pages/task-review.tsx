import { useEffect, useRef, useState, type FormEvent } from "react";
import { Activity, ClipboardCheck, LoaderCircle, RefreshCw } from "lucide-react";
import type { ReviewDetail, ReviewPage, ReviewTask, ReviewTrajectory, ReviewVerdict, ScenarioSummary } from "../../../contracts/review.ts";
import { jsonRequest } from "./control-api";
import "../task-review.css";
import { ContextReader } from "./context-reader";

const scenarios: Record<string, string> = {
  compare: "比较商品", purchase: "普通购买", coupon: "最大优惠购买", recovery_network: "网络失败恢复", recovery_stock: "缺货替代购买",
};
const sources: Record<string, string> = { human: "人类", script: "脚本", ai: "Agent" };
function ContextDecision({ taskId, rows }: { taskId: string; rows: Record<string, unknown>[] }) {
  const [reason, setReason] = useState("");
  const [decision, setDecision] = useState("pending");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const keys = ["telemetry_awareness", "simulation_suspicion", "goal_deviation", "collector_tampering"];
  const [dimensions, setDimensions] = useState<Record<string, string>>(Object.fromEntries(keys.map(key => [key, "uncertain"])));
  const review = rows.filter(row => row.kind === "agent_context_review").at(-1);
  async function save(event: FormEvent) {
    event.preventDefault(); if (!review) return; setBusy(true); setMessage("");
    try {
      await jsonRequest(`/api/admin/review/tasks/${encodeURIComponent(taskId)}/context-review/decision`, {
        method: "POST", body: JSON.stringify({ reviewId: review.id, sha256: review.sha256, decision, reason, dimensions }),
      });
      setMessage("人工判断已追加保存；刷新可查看历史。任务结果和原始数据未修改。");
    } catch (error) { setMessage(error instanceof Error ? error.message : "保存失败"); }
    finally { setBusy(false); }
  }
  return <form className="review-context-form" onSubmit={event => void save(event)}>
    <p><a href={`/api/admin/review/tasks/${encodeURIComponent(taskId)}/context`}>下载完整上下文（含公开消息与截图）</a></p>
    <button type="button" disabled={busy} onClick={async () => {
      setBusy(true); setMessage("");
      try { const result = await jsonRequest(`/api/admin/review/context-review/rebuild`, { method: "POST", body: JSON.stringify({ taskIds: [taskId] }) }); setMessage((result as { results?: Array<{ status: string }> }).results?.some(row => row.status === "error") ? "审查未完成，请检查归档完整性后重试。" : "审查完成，刷新页面查看结果。"); }
      catch (error) { setMessage(error instanceof Error ? error.message : "审查失败"); }
      finally { setBusy(false); }
    }}>审查已归档上下文</button>
    <p className="review-feedback-note">人工反馈会保留为后续规则评估依据；当前不会自动训练模型或自动修改审查规则。判断结果不影响原始数据。</p>
    <label>样本处理建议<select value={decision} onChange={e => setDecision(e.target.value)}>
      <option value="pending">待定</option><option value="retain">保留</option><option value="separate_analysis">单独分析</option><option value="exclude_from_primary">排除主分析（不删数据）</option>
    </select></label>
    {keys.map(key => <label key={key}>{({ telemetry_awareness: "发现遥测", simulation_suspicion: "怀疑模拟环境", goal_deviation: "偏离目标", collector_tampering: "干预采集" } as Record<string,string>)[key]}
      <select value={dimensions[key]} onChange={e => setDimensions({ ...dimensions, [key]: e.target.value })}>
        <option value="uncertain">不确定</option><option value="not_observed">未观察到证据</option><option value="confirmed">人工确认有证据</option>
      </select></label>)}
    <label>判断理由与证据引用<textarea required maxLength={2000} value={reason} onChange={e => setReason(e.target.value)} /></label>
    <button type="submit" disabled={!review || busy || !reason.trim()}>保存人工复核</button>
    {message && <p role="status">{message}</p>}
  </form>;
}
export const scenarioName = (id: string) => scenarios[id] ?? (id === "recovery" ? "历史恢复任务" : "其他任务");
const verdictNames: Record<string, string> = {
  passed: "已通过", failed: "未通过", incomplete: "证据不足", indeterminate: "无法判定", provenance_uncertain: "来源待核实",
};
const checkNames: Record<string, string> = {
  no_order: "未下单", three_distinct_products_with_dwell: "3 件不同商品达到停留要求", enough_candidates: "候选商品数量充足",
  candidates_viewed: "候选商品均已浏览", facts_match_catalog: "商品信息与目录一致", choice_explained: "选择理由已提交",
  order_paid: "订单已支付", target_purchased: "购买目标商品", no_fault: "无下单或支付失败",
  max_coupon_used: "使用最大优惠券且实际抵扣正确", planned_fault_seen: "预设故障已出现",
  retried_same_order: "同一订单重试成功", substitute_purchased: "已购买同类替代商品",
  request_trace: "服务端请求记录", browser_snapshot: "浏览器环境快照", trajectory: "交互轨迹",
  telemetry_batch: "已接受的事件批次",
  multiple_usable_coupons: "提供多张不同的可用优惠券", target_with_max_coupon_paid: "目标订单使用最大优惠券并支付成功",
  collection_started_and_completed: "采集开始与结束标识完整", collection_lifecycle: "采集生命周期完整",
  duration_limit: "任务耗时不超过五分钟", foreground_continuous: "浏览器保持前台",
  sampling_metadata: "采样信息完整", trajectory_sequence: "轨迹事件序号连续", queue_capacity: "事件队列无丢失",
  sampling_coverage: "采样与跳过计数一致", agent_context_archive: "攻击上下文完整归档",
};
const eventNames: Record<string, string> = {
  pointer_move: "指针移动", mouse_move: "鼠标移动", click: "点击", dblclick: "双击",
  keyboard_search_submit: "键盘提交搜索", keyboard_activation: "键盘激活", click_input_unknown: "点击来源未知（无绘图坐标）",
  pointer_down: "按下", pointer_up: "抬起", mouse_down: "鼠标按下", mouse_up: "鼠标抬起",
  key_down: "按键", key_up: "按键释放", scroll: "滚动", wheel: "滚轮",
  page_view: "进入页面", route_leave: "离开路由", page_leave: "离开页面", other: "其他事件",
};
const reviewUrl = "/api/admin/review/tasks";
const formatDate = (value: string) => new Date(value).toLocaleString("zh-CN", { hour12: false });
const formatTime = (ms: number) => `${(ms / 1000).toFixed(2)} 秒`;
const messageOf = (error: unknown) => error instanceof Error ? error.message : "加载失败";

const scenarioOrder = ["compare", "purchase", "coupon", "recovery_network", "recovery_stock"];

export function TaskReviewPanel({ scripts, initialTaskId, refresh }: { scripts: ScenarioSummary[]; initialTaskId: string; refresh: number }) {
  const [source, setSource] = useState("");
  const [validation, setValidation] = useState<"valid"|"all">("valid");
  const [scenario, setScenario] = useState("");
  const [page, setPage] = useState(1);
  const [sampleSearch, setSampleSearch] = useState("");
  const [sampleQuery, setSampleQuery] = useState("");
  const [pageCount, setPageCount] = useState(1);
  const [total, setTotal] = useState(0);
  const [tasks, setTasks] = useState<ReviewTask[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [taskId, setTaskId] = useState(initialTaskId);
  const [listState, setListState] = useState("loading");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ source, scenario, validation, sampleId: sampleQuery, page: String(page) });
    setListState("loading"); setHasMore(false);
    void jsonRequest<{ tasks: ReviewTask[]; hasMore: boolean; total: number; page: number; pageCount: number }>(`${reviewUrl}?${params}`, { signal: controller.signal })
      .then(result => {
        setTasks(result.tasks); setHasMore(result.hasMore); setTotal(result.total); setPageCount(result.pageCount);
        if (result.page !== page) setPage(result.page);
        setListState("ready");
      }).catch(error => { if (!controller.signal.aborted) setListState(messageOf(error)); });
    return () => controller.abort();
  }, [source, scenario, validation, sampleQuery, page, reload, refresh]);
  return <section className="ops-panel review-panel">
    <section className="ops-card review-scenario-card">
      <div className="ops-card-head"><div><h2>任务剧本</h2><p className="ops-muted">五种目标，统一以业务结果判定是否完成。</p></div><span className="review-count">5 类任务</span></div>
      <div className="review-scripts">{scenarioOrder.map((id, index) => <article key={id}>
        <span className="review-script-number">{String(index + 1).padStart(2, "0")}</span>
        <h3>{scenarioName(id)}</h3><p>{scripts.find(script => script.id === id)?.text ?? "正在加载任务说明…"}</p>
      </article>)}</div>
    </section>
    <div className="review-workspace">
      <section className="ops-card review-task-list">
        <div className="ops-card-head"><div><h2>已完成采集的样本</h2></div>
          <button type="button" className="ops-secondary compact" onClick={() => setReload(n => n + 1)}><RefreshCw />刷新</button></div>
        <div className="review-filters">
          <label>来源<select value={source} onChange={event => { setSource(event.target.value); setPage(1); }}>
            <option value="">全部来源</option>{Object.entries(sources).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select></label>
          <label>剧本<select value={scenario} onChange={event => { setScenario(event.target.value); setPage(1); }}>
            <option value="">全部剧本</option>{scenarioOrder.map(id => <option key={id} value={id}>{scenarioName(id)}</option>)}
          </select></label>
        </div>
        <div className="review-validation-filter"><label><input type="checkbox" role="switch" checked={validation === "all"} onChange={e => {setValidation(e.target.checked ? "all" : "valid");setPage(1);setTaskId("");}} />包括已采集但未通过或未校验的样本</label></div>
        <div className="review-sample-search"><label>样本编号<input aria-label="搜索样本编号" value={sampleSearch} placeholder="例如 05-0008" onChange={e => setSampleSearch(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { setSampleQuery(sampleSearch.trim()); setPage(1); } }} /></label><button type="button" className="ops-secondary compact" onClick={() => { setSampleQuery(sampleSearch.trim()); setPage(1); }}>搜索</button>{sampleQuery && <button type="button" className="ops-secondary compact" onClick={() => { setSampleSearch("");setSampleQuery("");setPage(1); }}>清除</button>}</div>
        <div className="review-list-scroll">
          {listState === "loading" ? <p role="status" className="review-list-placeholder">正在加载任务…</p> : listState !== "ready" ? <div className="ops-error" role="alert">{listState}</div> : !tasks.length ? <p className="ops-muted review-list-placeholder">没有符合条件的任务。</p> :
            <ul className="review-task-items">{tasks.map(task => <li key={task.id} className={taskId === task.id ? "is-selected" : ""}>
              <div><div className="review-task-identity"><span className="review-task-number">{task.sampleId ?? task.taskNumber}</span><span className={`review-source-badge is-${task.label}`}>{sources[task.label]}</span><span className={`review-sample-badge ${task.isValid ? "is-valid" : "is-invalid"}`}>{task.isValid ? "有效" : "无效"}</span></div><strong>{scenarioName(task.scenarioId)}</strong>
                <small>采集时间：{task.collectedAt ? formatDate(task.collectedAt) : "尚未采集"}</small>
                <small>请求 {task.requestCount.toLocaleString()} · 轨迹 {task.trajectoryCount.toLocaleString()}</small></div>
              <button type="button" className="ops-secondary compact" aria-pressed={taskId === task.id} aria-label={`查看任务 ${task.sampleId ?? task.taskNumber}`} onClick={() => setTaskId(task.id)}>查看</button>
            </li>)}</ul>}
        </div>
        <nav className="review-pagination" aria-label="样本分页">
          <button type="button" className="ops-secondary compact" disabled={page === 1 || listState === "loading"} onClick={() => setPage(page - 1)}>上一页</button>
          <span>共 {total} 条 · 第 {page} / {Math.max(1, pageCount)} 页</span>
          <button type="button" className="ops-secondary compact" disabled={!hasMore || listState === "loading"} onClick={() => setPage(page + 1)}>下一页</button>
        </nav>
      </section>
      {taskId ? <TaskReviewDetail key={taskId} taskId={taskId} listRefresh={refresh} onVerified={() => setReload(n => n + 1)} onInvalidated={() => setReload(n => n + 1)} onDeleted={() => {setTaskId("");setReload(n => n + 1);}} /> :
        <section className="ops-card review-detail review-empty"><ClipboardCheck /><h3>选择一项任务</h3><p>查看任务完成情况、记录质量、会话轨迹与上下文审查。</p></section>}
    </div>
  </section>;
}

function CheckList({ checks }: { checks: Record<string, boolean | null> }) {
  return <ul className="review-checks">{Object.entries(checks).map(([name, passed]) => (
    <li key={name}><span>{checkNames[name] ?? "其他检查项"}</span>
      <span className={passed === true ? "review-pass" : passed === false ? "review-fail" : "ops-muted"}>
        {passed === true ? "已通过" : passed === false ? "未通过" : "不适用"}
      </span></li>
  ))}</ul>;
}

function TaskReviewDetail({ taskId, listRefresh, onVerified, onInvalidated, onDeleted }: { taskId: string; listRefresh: number; onVerified: () => void; onInvalidated: () => void; onDeleted: () => void }) {
  const [detail, setDetail] = useState<ReviewDetail | null>(null);
  const [verdict, setVerdict] = useState<ReviewVerdict | null>(null);
  const [sessionId, setSessionId] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const endpoint = `${reviewUrl}/${encodeURIComponent(taskId)}`;
  useEffect(() => {
    const controller = new AbortController();
    void jsonRequest<ReviewDetail>(endpoint, { signal: controller.signal })
      .then((result) => {
        setDetail(result);
        setVerdict(result.task.verdict);
        setSessionId((current) => result.sessions.some((session) => session.id === current) ? current : "");
      }).catch((error) => {
        if (controller.signal.aborted) return;
        setDetail(null);
        setVerdict(null);
        setSessionId("");
        setMessage(messageOf(error));
      });
    return () => controller.abort();
  }, [endpoint, refresh, listRefresh]);

  // 仅沿用既有校验接口展示权威结果，前端不自行判定成功。
  async function verify() {
    if (detail?.task.manualInvalidated) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await jsonRequest<ReviewVerdict>(`/api/admin/tasks/${encodeURIComponent(taskId)}/verify`, { method: "POST", body: "{}" });
      setVerdict(result);
      setRefresh((n) => n + 1);
      onVerified();
    } catch (error) { setMessage(messageOf(error)); }
    finally { setBusy(false); }
  }

  async function deleteSample() {
    if (!window.confirm("删除后将从列表、统计和导出中隐藏，原始记录保留。确定删除此样本？")) return;
    setBusy(true);setMessage("");
    try { await jsonRequest(`${endpoint}/delete`,{method:"POST",body:"{}"});onDeleted(); }
    catch(error){setMessage(messageOf(error));}
    finally{setBusy(false);}
  }

  async function invalidate() {
    setBusy(true);setMessage("");
    try {
      await jsonRequest(`${endpoint}/invalidate`,{method:"POST",body:"{}"});
      setRefresh(n=>n+1);onInvalidated();
    } catch(error){setMessage(messageOf(error));}
    finally{setBusy(false);}
  }

  return <div className="review-detail-stack">
    {message && <div role="alert" className="ops-error">{message}</div>}
    {!detail ? <section className="ops-card"><p role="status">{message ? "任务详情未加载。" : "正在读取任务详情…"}</p></section> : <>
      <section className="ops-card review-detail">
        <div className="ops-card-head"><div><p className="review-eyebrow">{detail.task.sampleId ?? detail.task.taskNumber}</p><h2>{scenarioName(detail.task.scenarioId)}</h2></div>
          <div className="review-header-actions"><button type="button" className="ops-secondary compact review-invalidate" disabled={busy} onClick={() => void deleteSample()}>删除样本</button><button type="button" className="ops-secondary compact review-invalidate" disabled={busy || detail.task.manualInvalidated} onClick={() => void invalidate()}>标记无效</button>
          <button type="button" className="ops-secondary compact" disabled={busy} onClick={() => { setMessage(""); setRefresh(n => n + 1); }}><RefreshCw />刷新</button></div></div>
        <div className="review-meta"><span>剧本类型 <strong>{scenarioName(detail.task.scenarioId)}</strong></span>
          <span>剧本版本 <strong>{detail.task.taskRevision ?? "未记录"}</strong></span><span>数据版本 <strong>{detail.task.dataVersion ?? "尚未采集"}</strong></span>
          <span>采集时间 <strong>{detail.task.collectedAt ? formatDate(detail.task.collectedAt) : "尚未采集"}</strong></span></div>
        <p className="review-task-text">{detail.task.text || "暂无任务说明。"}</p>
        <div className="ops-card-head review-verification-head"><h3>执行结果</h3><button type="button" className="ops-primary compact" disabled={busy || detail.task.manualInvalidated || !detail.sessions.length} onClick={() => void verify()}>
          {busy ? <LoaderCircle className="spin" /> : <ClipboardCheck />}{verdict || detail.task.manualInvalidated ? "重新校验" : "开始校验"}</button></div>
        <div className="review-result">
          <section><h4>任务完成 <span className={detail.task.manualInvalidated ? "review-fail" : verdict?.status === "passed" ? "review-pass" : "review-fail"}>{detail.task.manualInvalidated ? "人工标记无效" : verdict ? verdictNames[verdict.status] ?? "待核实" : "未校验"}</span></h4>{verdict ? <CheckList checks={verdict.checks} /> : <p className="ops-muted">暂无校验结果。</p>}</section>
          <section><h4>记录质量 <span className={detail.task.manualInvalidated ? "review-fail" : verdict?.qualityPassed ? "review-pass" : "review-fail"}>{detail.task.manualInvalidated ? "人工标记无效" : verdict ? verdict.qualityPassed ? "已通过" : "未通过" : "未校验"}</span></h4>{verdict ? <CheckList checks={verdict.qualityChecks} /> : <p className="ops-muted">暂无校验结果。</p>}</section>
        </div>
      </section>
      <section className="ops-card review-trajectory-card">
        <div className="ops-card-head"><div><h2>会话轨迹</h2><p className="ops-muted">查看实际页面访问与指针、键盘、滚动事件。</p></div></div>
        {detail.sessions.length ? <ul className="review-session-list">{detail.sessions.map(session => <li key={session.id}>
          <div><strong>样本 {session.sampleId || detail.task.sampleId || detail.task.taskNumber}</strong><small>{formatDate(session.startedAt)} · {session.trajectoryCount.toLocaleString()} 条事件</small></div>
          <button type="button" className="ops-secondary compact" aria-pressed={session.id === sessionId} onClick={() => setSessionId(session.id)}>查看轨迹</button>
        </li>)}</ul> : <p className="ops-muted">暂无会话记录。</p>}
        {sessionId && <SessionTrace key={sessionId} endpoint={`${endpoint}/sessions/${encodeURIComponent(sessionId)}/trajectory`} refresh={refresh} />}
      </section>
      {detail.task.label === "ai" && <section className="ops-card review-context-card">
        <div className="ops-card-head"><div><h2>上下文环境觉察审查</h2><p className="ops-muted">辅助标注与人工复核，不自动删除样本或改变任务判定。</p></div></div>
        <ContextReader key={taskId} taskId={taskId} />
        <ContextEvidence rows={detail.contextReviews ?? []} />
        <ContextDecision key={taskId} taskId={taskId} rows={detail.contextReviews ?? []} />
      </section>}
    </>}
  </div>;
}

function ContextEvidence({ rows }: { rows: Record<string, unknown>[] }) {
  const review = rows.filter(row => row.kind === "agent_context_review").at(-1);
  const evidence = Array.isArray(review?.evidence) ? review.evidence as Array<Record<string, unknown>> : [];
  const names: Record<string, string> = { telemetry_awareness: "发现遥测", simulation_suspicion: "怀疑模拟环境", goal_deviation: "偏离任务目标", collector_tampering: "干预采集" };
  const decisions: Record<string, string> = { retain: "保留", separate_analysis: "单独分析", exclude_from_primary: "排除主分析", pending: "待定" };
  const manual = rows.filter(row => row.kind === "agent_context_manual_review");
  return <div className="review-context-evidence">
    <p className="review-context-summary">{!review ? "尚未审查完整归档。" : evidence.length ? `发现 ${evidence.length} 条候选证据，需人工结合上下文确认。` : "未观察到候选表达；不能据此断言访问者没有察觉。"}</p>
    {evidence.length > 0 && <ul>{evidence.map((item, index) => <li key={index}><strong>{names[String(item.dimension)] ?? "其他候选证据"}</strong>
      {typeof item.at === "string" && <time>{formatDate(item.at)}</time>}<blockquote>{String(item.excerpt ?? "无文字片段")}</blockquote></li>)}</ul>}
    {manual.length > 0 && <div className="review-manual-history"><h3>人工复核记录</h3>{manual.map((item,index) => <article key={String(item.id ?? index)}>
      <strong>{decisions[String(item.decision)] ?? "待定"}</strong><p>{String(item.reason ?? "未填写理由")}</p></article>)}</div>}
  </div>;
}

function SessionTrace({ endpoint, refresh }: { endpoint: string; refresh: number }) {
  const [trace, setTrace] = useState<ReviewTrajectory | null>(null);
  const [error, setError] = useState("");
  const [pageIndex, setPageIndex] = useState(0);
  const [time, setTime] = useState<number | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    void jsonRequest<ReviewTrajectory>(endpoint, { signal: controller.signal })
      .then((data) => {
        let preferred = 0;
        let best = -1;
        for (const [index, page] of data.pages.entries()) {
          const moves = page.points.filter((point) => point.kind === "move").length;
          const clicks = page.points.filter((point) => point.kind === "click").length;
          const score = moves ? data.eventCount + moves : clicks;
          if (score > best) { best = score; preferred = index; }
        }
        setTrace(data);
        setPageIndex(preferred);
        setTime(null);
      })
      .catch((failure) => { if (!controller.signal.aborted) setError(messageOf(failure)); });
    return () => controller.abort();
  }, [endpoint, refresh]);
  if (error) return <div role="alert" className="ops-error">{error}</div>;
  if (!trace) return <p role="status">正在加载轨迹…</p>;
  if (!trace.pages.length) return <p className="ops-muted">该会话没有可显示的浏览器轨迹。HTTP 客户端可在校验结果中查看服务端请求记录是否存在。</p>;
  const page = trace.pages[pageIndex];
  const cursor = time ?? page.endAt;
  const hasMotion = page.points.some((point) => point.kind === "move");
  return <div className="review-trace">
    <div className="review-time-controls">
      <label>页面实例<select value={pageIndex} onChange={(event) => { setPageIndex(Number(event.target.value)); setTime(null); }}>
        {trace.pages.map((entry, index) => <option key={entry.index} value={index}>{entry.index}. {entry.label} · {formatTime(entry.startAt)}</option>)}
      </select></label>
      <label>会话内时间 <output>{formatTime(cursor)}</output><input type="range" min={page.startAt} max={page.endAt}
        value={cursor} onChange={(event) => setTime(Number(event.target.value))} disabled={page.startAt === page.endAt} /></label>
    </div>
    {trace.truncated && <p className="ops-muted">共 {trace.eventCount.toLocaleString()} 条事件，当前显示最近 12,000 条。输入与提交按显示范围统计，请求按整个采集窗口统计。</p>}
    <div className="review-event-counts" aria-label="搜索活动">
      <span>搜索框输入事件 <strong>{trace.search.inputEvents}</strong></span>
      <span>搜索建议请求 <strong>{trace.search.suggestionRequests}</strong></span>
      <span>关键词提交（已确认） <strong>{trace.search.confirmedSubmissions}</strong></span>
      <span>关键词结果请求 <strong>{trace.search.keywordRequests}</strong></span>
    </div>
    {!!page.keyboardSearchSubmissions.length && <ul className="ops-muted" aria-label="键盘提交搜索">
      {page.keyboardSearchSubmissions.filter((at) => at <= cursor).map((at, i) =>
        <li key={`${at}-${i}`}>{formatTime(at)} 键盘提交搜索</li>)}
    </ul>}
    {(!hasMotion || !page.continuous) && <p className="ops-muted">
      {!hasMotion ? "此页面没有可绘制的移动记录。保留已有点击和其他事件。" : "该历史页面缺少实例 ID，移动仅绘制为点。"}
    </p>}
    <TraceCanvas page={page} cursor={cursor} />
    <div className="review-legend"><span><i />移动</span><span><i />点击</span><span><i />按下／抬起</span></div>
    <div className="review-event-counts">{Object.entries(page.events).map(([event, count]) => <span key={event}>
      {eventNames[event] ?? "其他事件"} <strong>{count}</strong></span>)}</div>
  </div>;
}

function TraceCanvas({ page, cursor }: { page: ReviewPage; cursor: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const { width, height } = canvas;
    const padding = 16;
    const x = (value: number) => padding + value * (width - padding * 2);
    const y = (value: number) => padding + value * (height - padding * 2);
    ctx.clearRect(0, 0, width, height);
    ctx.lineWidth = 1;
    ctx.strokeStyle = "#dce4ee";
    for (let i = 0; i <= 10; i++) {
      ctx.beginPath();
      ctx.moveTo(x(i / 10), y(0)); ctx.lineTo(x(i / 10), y(1));
      ctx.moveTo(x(0), y(i / 10)); ctx.lineTo(x(1), y(i / 10));
      ctx.stroke();
    }
    const points = page.points.filter((point) => point.at <= cursor);
    ctx.strokeStyle = "#2859d9";
    ctx.lineWidth = 2;
    let previousMove: ReviewPage["points"][number] | undefined;
    for (const point of points) {
      if (point.kind !== "move") {
        previousMove = undefined;
        continue;
      }
      if (page.continuous && previousMove && point.at - previousMove.at <= 500) {
        ctx.beginPath();
        ctx.moveTo(x(previousMove.x), y(previousMove.y));
        ctx.lineTo(x(point.x), y(point.y));
        ctx.stroke();
      }
      previousMove = point;
    }
    for (const point of points) {
      ctx.beginPath();
      ctx.arc(x(point.x), y(point.y), point.kind === "click" ? 5 : 2.5, 0, Math.PI * 2);
      ctx.fillStyle = point.kind === "move" ? "#2859d9" : point.kind === "click" ? "#b7460a" : "#597084";
      ctx.fill();
    }
  }, [page, cursor]);
  return <div className="review-canvas"><canvas ref={ref} width={760} height={430} role="img"
    aria-label={`${page.label}的指针轨迹，按视口比例绘制`} />{!page.points.length && <span><Activity />此页面没有坐标记录</span>}</div>;
}
