import { reviewEvidence, reviewSQL, unionStores } from "./mysql-review";
import {requestInWindow,requestWindows} from "../../contracts/collection-state";
import type { SQLInputValue } from "node:sqlite";
import type { ReviewDetail, ReviewPage, ReviewPoint, ReviewTask, ReviewTrajectory } from "../../contracts/review";
import type { TaskVerdict } from "../../contracts/research";
import type { TaskInstance } from "../../contracts/task";

/** 展示层只需要只读查询能力，不依赖数据库实现或其他平台的服务模块。 */
export interface ReviewQueryStore { db: Pick<import("../../contracts/query-store").QueryStore, "prepare">; mysql?:boolean }
export type ResolveProductTitle = (slug: string) => string | undefined;
export type ResolveCategoryName = (slug: string) => string | undefined;

type ReviewRow = {
  task: string;
  dataVersion: number | null;
  verdict: string | null;
  expiresAt: string | null;
  usedAt: string | null;
  taskRevision: number | null;
  taskSequence: number | null;
  collectedAt: string | null;
  requestCount: number;
  trajectoryCount: number;
  sampleId: string;
  isValid: number;
  manualInvalidated: number;
  validatedAt: string | null;
  validityReason: string;
};
/** SQL 表达式仅由内部调用者提供。 */
export function requestWindowBounds(task: string, session: string) {
  return {
    start: `COALESCE((SELECT MIN(COALESCE(json_extract(b.data_json,'$.startedAt'),b.occurred_at))
      FROM records b WHERE b.task_id=${task} AND b.session_id=${session} AND b.kind='collection_started'),'0000')`,
    end: `COALESCE((SELECT MAX(COALESCE(json_extract(e.data_json,'$.completedAt'),e.occurred_at))
      FROM records e WHERE e.task_id=${task} AND e.session_id=${session} AND e.kind='collection_completed'),'9999')`,
  };
}

/** 请求可跨越开始边界，但不能在结束之后才发起。 */
export function requestWindowSql(alias: string) {
  const { start, end } = requestWindowBounds(`${alias}.task_id`, `${alias}.session_id`);
  return `COALESCE(json_extract(${alias}.data_json,'$.appReceivedAt'),${alias}.occurred_at)<=${end}
    AND ${alias}.occurred_at>=${start}`;
}
// 票据使用相关子查询，不让重签票据把同一任务复制成多行。
const taskProjection = `SELECT t.data_json AS task, v.data_json AS verdict,
  t.is_valid AS isValid,t.manual_invalidated AS manualInvalidated,t.validated_at AS validatedAt,t.validity_reason AS validityReason,
  (SELECT COUNT(*) FROM completed_sessions s CROSS JOIN records r ON r.task_id=s.task_id AND r.session_id=s.id
    WHERE s.task_id=t.id AND r.kind IN ('request','post_collection_request') AND (t.is_valid=0 OR (${requestWindowSql('r')}))) AS requestCount,
  (SELECT COUNT(*) FROM completed_sessions s CROSS JOIN records r ON r.task_id=s.task_id AND r.session_id=s.id
    WHERE s.task_id=t.id AND r.kind='trajectory') AS trajectoryCount,
  (SELECT MIN(s.data_version) FROM completed_sessions s WHERE s.task_id=t.id) AS dataVersion,t.task_version AS taskRevision,t.task_sequence AS taskSequence,t.sample_id AS sampleId,
  (SELECT MIN(s.started_at) FROM completed_sessions s WHERE s.task_id=t.id) AS collectedAt,
  (SELECT k.expires_at FROM tickets k WHERE k.task_id=t.id ORDER BY k.expires_at DESC,k.id DESC LIMIT 1) AS expiresAt,
  (SELECT MAX(k.used_at) FROM tickets k WHERE k.task_id=t.id) AS usedAt`;

const hasCompletedSession = "EXISTS (SELECT 1 FROM completed_sessions s WHERE s.task_id=t.id)";

function taskSummary(row: ReviewRow, task: TaskInstance = JSON.parse(row.task)): ReviewTask {
  const verdict = row.verdict ? JSON.parse(row.verdict) as TaskVerdict : null;
  return {
    id: task.id, batchId: task.batchId, label: task.label, sourceSubtype: task.sourceSubtype, scenarioId: task.scenarioId,
    issuedAt: task.issuedAt, dataVersion: row.dataVersion ?? null,
    taskVersion: task.taskVersion ?? null, ticket: row.expiresAt ? { expiresAt: row.expiresAt, usedAt: row.usedAt } : null,
    taskRevision: row.taskRevision == null ? null : Number(row.taskRevision),
    taskNumber: row.sampleId, sampleId: row.sampleId,
    isValid: row.isValid === 1, manualInvalidated: row.manualInvalidated === 1, validityReason: row.validityReason,
    validationState: row.manualInvalidated === 1 ? "manual_invalidated" : row.isValid === 1 ? "valid" : row.validatedAt ? "invalid" : verdict ? "stale" : "unverified",
    collectedAt: row.collectedAt, requestCount: Number(row.requestCount), trajectoryCount: Number(row.trajectoryCount),
    verdict: verdict ? {
      status: verdict.status, checks: verdict.checks, qualityChecks: verdict.qualityChecks, qualityPassed: verdict.qualityPassed,
      verifiedAt: verdict.verifiedAt,
    } : null,
  };
}

export function listReviewTasks(research: ReviewQueryStore, query: Record<string, unknown>, scenarioIds: readonly string[], validOnly = false) {
  const filters: string[] = validOnly ? ["t.is_delete=0", "t.is_valid=1"] : ["t.is_delete=0"];
  filters.push(hasCompletedSession);
  if (query.validation === "invalid") filters.push("t.is_valid=0");
  const args: SQLInputValue[] = [];
  if (typeof query.sampleId === "string" && query.sampleId.trim()) {
    filters.push("(instr(t.sample_id,?)=1 OR EXISTS(SELECT 1 FROM completed_sessions sx WHERE sx.task_id=t.id AND instr(sx.sample_id,?)=1))");
    const sample = query.sampleId.trim().slice(0, 80);
    args.push(sample, sample);
  }
  if (["human", "script", "ai"].includes(String(query.source))) {
    filters.push("t.label=?");
    args.push(String(query.source));
  }
  if (scenarioIds.some((id) => id === query.scenario)) {
    filters.push("t.scenario_id=?");
    args.push(String(query.scenario));
  }
  if (typeof query.q === "string" && query.q.trim()) {
    const term = query.q.trim().slice(0, 100);
    filters.push("(instr(lower(t.id), lower(?))=1 OR instr(lower(t.batch_id), lower(?))>0)");
    args.push(term, term);
  }
  const requestedPage = typeof query.page === "string" ? Number(query.page) : 1;
  const pageSize = 20;
  const where = filters.length ? "WHERE " + filters.join(" AND ") : "";
  const total = research.mysql ? research.db.prepare(reviewSQL(where,true)).all(...args,...args).reduce((n,r)=>n+Number(r.n),0) : Number(research.db.prepare(`SELECT COUNT(*) AS n FROM tasks t ${where}`).get(...args)!.n);
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Number.isSafeInteger(requestedPage) ? Math.min(pageCount, Math.max(1, requestedPage)) : 1;
  const rows = research.mysql ? research.db.prepare(reviewSQL(where)+` ORDER BY issued DESC,uuid DESC LIMIT 21 OFFSET ${(page-1)*pageSize}`).all(...args,...args) as unknown as ReviewRow[] : research.db.prepare(`WITH page AS MATERIALIZED (
    SELECT t.id FROM tasks t ${where} ORDER BY t.issued_at DESC,t.id DESC LIMIT ? OFFSET ?
  )
  ${taskProjection} FROM page CROSS JOIN tasks t ON t.id=page.id
  LEFT JOIN verdicts v ON v.task_id=t.id ORDER BY t.issued_at DESC,t.id DESC`)
    .all(...args, pageSize + 1, (page - 1) * pageSize) as unknown as ReviewRow[];
  return { tasks: rows.slice(0, pageSize).map((row) => taskSummary(row)), hasMore: rows.length > pageSize,
    total, page, pageSize, pageCount };
}

/** 展示分类取可信任务，不用会话中旧版泛化的purchase/compare快照。 */
export function canonicalReviewScenario(task: Pick<TaskInstance, "scenarioId" | "recoveryFault">): string {
  if (["compare", "purchase", "coupon", "recovery_network", "recovery_stock"].includes(task.scenarioId)) return task.scenarioId;
  if (task.scenarioId === "recovery") return task.recoveryFault === "network_error" ? "recovery_network"
    : task.recoveryFault === "out_of_stock" ? "recovery_stock" : "unspecified";
  return "unspecified";
}

export function getReviewDetail(research: ReviewQueryStore, taskId: string): ReviewDetail | null {
  const row = research.mysql ? research.db.prepare(reviewSQL("WHERE t.id=? AND t.is_delete=0")).get(taskId,taskId) as ReviewRow|undefined : research.db.prepare(`${taskProjection} FROM tasks t LEFT JOIN verdicts v ON v.task_id=t.id
    WHERE t.id=? AND t.is_delete=0 AND ${hasCompletedSession}`).get(taskId) as ReviewRow | undefined;
  if (!row) return null;
  const task = JSON.parse(row.task) as TaskInstance;
  const sessions = research.mysql ? research.db.prepare(unionStores("SELECT id,sample_id AS sampleId,started_at AS startedAt,event_count AS trajectoryCount FROM @db.sessions WHERE completed=1 AND is_delete=0 AND task_id=?")+" ORDER BY startedAt,id").all(taskId,taskId) as unknown as ReviewDetail["sessions"] : research.db.prepare(`SELECT s.id,s.sample_id AS sampleId,s.started_at AS startedAt,
    (SELECT COUNT(*) FROM records r WHERE r.task_id=s.task_id AND r.session_id=s.id AND r.kind='trajectory') AS trajectoryCount
    FROM completed_sessions s WHERE s.task_id=? ORDER BY s.started_at,s.id`).all(taskId) as unknown as ReviewDetail["sessions"];
  const contextReviews = research.mysql ? reviewEvidence(research.db,taskId,["agent_context_review","agent_context_manual_review"]).map(r=>({...r.data,id:r.id,kind:r.kind})) : research.db.prepare(`SELECT r.id,r.kind,r.data_json FROM completed_sessions s
    CROSS JOIN records r ON r.task_id=s.task_id AND r.session_id=s.id
    WHERE s.task_id=? AND r.kind IN ('agent_context_review','agent_context_manual_review') ORDER BY r.occurred_at,r.rowid`)
    .all(taskId).map(row => ({ ...JSON.parse(String(row.data_json)), id: String(row.id), kind: String(row.kind) }) as Record<string, unknown>);
  return { task: { ...taskSummary(row, task), text: task.taskText ?? "", recoveryFault: task.recoveryFault ?? null }, sessions, contextReviews };
}

const simplePages: Record<string, string> = {
  "/": "首页", "/cart": "购物车", "/compare": "商品对比", "/checkout": "结算",
  "/favorites": "收藏", "/orders": "订单列表", "/service": "客户服务",
};

function searchParams(route: string) {
  return new URLSearchParams(route.split("#", 1)[0].split("?").slice(1).join("?"));
}

function keywordPage(route: string) {
  return route.split(/[?#]/, 1)[0] === "/search" && !!searchParams(route).get("q")?.trim();
}

function safePageLabel(route: string, resolveProductTitle: ResolveProductTitle, resolveCategoryName: ResolveCategoryName) {
  const pathname = route.split(/[?#]/, 1)[0];
  if (pathname === "/search") {
    if (keywordPage(route)) return "关键词搜索";
    const category = searchParams(route).get("category");
    if (!category) return "商品列表";
    const name = resolveCategoryName(category);
    return name ? `分类浏览 · ${name}` : "分类浏览";
  }
  if (pathname.startsWith("/product/")) {
    try { return resolveProductTitle(decodeURIComponent(pathname.slice(9))) ?? "商品详情"; }
    catch { return "商品详情"; }
  }
  if (pathname.startsWith("/order/")) return "订单详情";
  if (pathname.startsWith("/payment/confirm/")) return "确认支付";
  if (pathname.startsWith("/payment/result/")) return "支付结果";
  if (pathname.startsWith("/payment/")) return "支付";
  return Object.hasOwn(simplePages, pathname) ? simplePages[pathname] : "其他页面";
}

const movement: Record<string, ReviewPoint["kind"]> = {
  pointer_move: "move", mouse_move: "move", click: "click", dblclick: "click",
  pointer_down: "down", mouse_down: "down", pointer_up: "up", mouse_up: "up",
};
const visibleEvents = new Set([
  ...Object.keys(movement), "scroll", "wheel", "key_down", "key_up",
  "page_view", "route_leave", "page_show", "page_hide", "page_leave", "visibility_change",
  "business_action", "network_request", "client_ready", "telemetry_ready", "pointer_cancel",
]);

type TraceRow = {
  pageId: string | null; route: string | null; at: string | null; receivedAt: string; sequence: number | null;
  eventType: string | null; x: number | null; y: number | null; width: number | null; height: number | null;
  ratioX: number | null; ratioY: number | null;
  documentId: string | null; target: string | null; keyCode: string | null; pointerType: string | null;
};
const TRACE_LIMIT = 12_000;

function normalizedPoint(ratio: number | null, coordinate: number | null, extent: number | null) {
  const value = ratio ?? (coordinate !== null && extent && extent > 0 ? coordinate / extent : NaN);
  return Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
}

export function getReviewTrajectory(research: ReviewQueryStore, taskId: string, sessionId: string,
  resolveProductTitle: ResolveProductTitle, resolveCategoryName: ResolveCategoryName = () => undefined): ReviewTrajectory | null {
  const session = research.mysql ? research.db.prepare(unionStores("SELECT id FROM @db.sessions WHERE completed=1 AND is_delete=0 AND task_id=? AND id=?")).get(taskId,sessionId,taskId,sessionId) : research.db.prepare("SELECT id FROM completed_sessions WHERE task_id=? AND id=?").get(taskId, sessionId);
  if (!session) return null;
  const evidence = research.mysql ? reviewEvidence(research.db,taskId,["trajectory","request","post_collection_request","collection_started","collection_resumed","collection_completed"],sessionId) : null;
  const events = evidence?.filter(r=>r.kind==="trajectory");
  const total = events ? {n:events.length} : research.db.prepare("SELECT COUNT(*) AS n FROM records WHERE task_id=? AND session_id=? AND kind='trajectory'")
    .get(taskId, sessionId) as { n: number };
  // 仅查询绘图和统计字段。页面不接收原始输入、票据、Cookie、查询参数或浏览器指纹；
  // 像素坐标与页面标识只在服务端用于归一化和分组，不直接输出。
  const rows = events ? events.slice(-TRACE_LIMIT).reverse().map(({data:d,occurredAt})=>{
    let payload;
    try { payload=JSON.parse(String(d.payloadJson)); } catch { payload={}; }
    return {receivedAt:occurredAt,pageId:d.pageViewId,route:d.route,at:d.clientTimestamp,sequence:d.sequence,eventType:d.eventType,
      x:d.clientX,y:d.clientY,width:d.viewportWidth,height:d.viewportHeight,ratioX:d.xRatio,ratioY:d.yRatio,
      documentId:d.documentId,target:d.targetTrackId,keyCode:payload?.code,pointerType:payload?.pointerType} as TraceRow;
  }) : research.db.prepare(`SELECT occurred_at AS receivedAt,
    json_extract(data_json,'$.pageViewId') AS pageId,json_extract(data_json,'$.route') AS route,
    json_extract(data_json,'$.clientTimestamp') AS at,json_extract(data_json,'$.sequence') AS sequence,
    json_extract(data_json,'$.eventType') AS eventType,
    json_extract(data_json,'$.clientX') AS x,json_extract(data_json,'$.clientY') AS y,
    json_extract(data_json,'$.viewportWidth') AS width,json_extract(data_json,'$.viewportHeight') AS height,
    json_extract(data_json,'$.xRatio') AS ratioX,json_extract(data_json,'$.yRatio') AS ratioY,
    json_extract(data_json,'$.documentId') AS documentId,json_extract(data_json,'$.targetTrackId') AS target,
    CASE WHEN json_valid(json_extract(data_json,'$.payloadJson')) THEN json_extract(json_extract(data_json,'$.payloadJson'),'$.code') END AS keyCode,
    CASE WHEN json_valid(json_extract(data_json,'$.payloadJson')) THEN json_extract(json_extract(data_json,'$.payloadJson'),'$.pointerType') END AS pointerType
    FROM records WHERE task_id=? AND session_id=? AND kind='trajectory'
    ORDER BY occurred_at DESC,id DESC LIMIT ?`).all(taskId, sessionId, TRACE_LIMIT) as unknown as TraceRow[];
  const chronological = rows.map((row) => {
    const eventTime = Date.parse(row.at ?? "");
    return { row, at: Number.isFinite(eventTime) ? eventTime : Date.parse(row.receivedAt) };
  }).filter(({ at }) => Number.isFinite(at)).sort((a, b) =>
    a.at - b.at || (a.row.sequence ?? 0) - (b.row.sequence ?? 0),
  );
  const pages = new Map<string, ReviewPage>();
  const origin = chronological[0]?.at ?? 0;
  const search = { inputEvents: 0, suggestionRequests: 0, confirmedSubmissions: 0, keywordRequests: 0 };
  const windows = requestWindows(evidence??[]);
  const active = evidence?.filter(r=>requestInWindow(r,windows));
  const requests = active ? {
    suggestions:active.filter(r=>r.data.routeTemplate==="/api/store/search/suggestions").length,
    keywords:active.filter(r=>r.data.routeTemplate==="/api/store/search" && Array.isArray(r.data.queryKeys) && r.data.queryKeys.includes("q")).length
  } : research.db.prepare(`SELECT
    COUNT(CASE WHEN json_extract(r.data_json,'$.routeTemplate')='/api/store/search/suggestions' THEN 1 END) AS suggestions,
    COUNT(CASE WHEN json_extract(r.data_json,'$.routeTemplate')='/api/store/search'
      AND EXISTS (SELECT 1 FROM json_each(r.data_json,'$.queryKeys') WHERE value='q') THEN 1 END) AS keywords
    FROM records r WHERE r.task_id=? AND r.session_id=? AND r.kind IN ('request','post_collection_request')
      AND (${requestWindowSql('r')})`).get(taskId, sessionId)!;
  search.suggestionRequests = Number(requests.suggestions);
  search.keywordRequests = Number(requests.keywords);
  const keys = new Map<string, { at: number; target: string; enter: boolean }>();
  const pointerButtons = new Map<string, { at: number; x: number | null; y: number | null }>();
  let searchSubmit: number | undefined;
  for (const { row, at: wallTime } of chronological) {
    const route = row.route ?? "";
    const label = safePageLabel(route, resolveProductTitle, resolveCategoryName);
    const continuous = typeof row.pageId === "string" && !!row.pageId;
    const key = continuous ? "id:" + row.pageId : "legacy:" + label;
    const at = wallTime - origin;
    let page = pages.get(key);
    if (!page) {
      page = { index: pages.size + 1, label, startAt: at, endAt: at, continuous, events: {}, points: [], keyboardSearchSubmissions: [] };
      pages.set(key, page);
    }
    page.endAt = at;
    // route_leave 的外层路径可能已指向下一页；当前页面的名称以 page_view 为准。
    if (row.eventType === "page_view") {
      page.label = label;
      if (searchSubmit !== undefined && at - searchSubmit <= 2000 && keywordPage(route)) search.confirmedSubmissions++;
      searchSubmit = undefined;
    }
    const input = row.target === "global-search-input";
    const searchButton = row.target === "global-search-submit";
    if (row.eventType === "input" && input) search.inputEvents++;
    const inputKey = row.documentId || key;
    if (row.eventType === "key_down" && row.target && ["Enter", "NumpadEnter", "Space"].includes(row.keyCode ?? "")) {
      keys.set(inputKey, { at, target: row.target, enter: row.keyCode !== "Space" });
    }
    let event = row.eventType && visibleEvents.has(row.eventType) ? row.eventType : "other";
    if (["pointer_down", "mouse_down", "pointer_up", "mouse_up"].includes(event)) {
      keys.delete(inputKey);
      pointerButtons.set(inputKey, { at, x: row.x, y: row.y });
    }
    if (event === "click" || event === "dblclick") {
      if (event === "click" && searchButton) searchSubmit = at;
      const keyboard = keys.get(inputKey);
      const button = pointerButtons.get(inputKey);
      const atOrigin = row.x === 0 && row.y === 0 || row.ratioX === 0 && row.ratioY === 0;
      const pairedPointer = button && at - button.at <= 500 && button.x === row.x && button.y === row.y;
      if (atOrigin && !row.pointerType && !pairedPointer) {
        const fromSearchEnter = searchButton && keyboard?.target === "global-search-input" && keyboard.enter;
        if (keyboard && at - keyboard.at <= 500 && (fromSearchEnter || keyboard.target === row.target)) {
          event = searchButton ? "keyboard_search_submit" : "keyboard_activation";
          if (searchButton) page.keyboardSearchSubmissions.push(at);
        } else {
          event = "click_input_unknown";
        }
      }
      keys.delete(inputKey);
    }
    page.events[event] = (page.events[event] ?? 0) + 1;
    const kind = Object.hasOwn(movement, event) ? movement[event] : undefined;
    if (kind) {
      const x = normalizedPoint(row.ratioX, row.x, row.width);
      const y = normalizedPoint(row.ratioY, row.y, row.height);
      if (x !== null && y !== null) page.points.push({ at, x, y, kind });
    }
  }
  return { pages: [...pages.values()], eventCount: total.n, truncated: total.n > rows.length, search };
}
