import { createWriteStream } from "node:fs";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { ZipArchive } from "archiver";
import parquet from "parquetjs-lite";
import { eventDataset } from "./telemetry";
import { eventMonotonicMs, pointerCaptureAudit } from "./pointer-audit";
import { observedRequestTopology } from "./request-topology";
import type { RequestPageLinkage } from "./request-linkage";

interface SessionRow {
  sessionId: string;
  sampleId?: string | null;
  label: string | null;
  collectionTaskId: string | null;
  startedAt: string;
  endedAt: string;
  sourceIp: string;
  userAgent: string;
  requestCount: number;
  trajectoryCount: number;
  collectionLinkId?: string | null;
  participantId?: string | null;
  nickname?: string | null;
  captureMode?: "unlabeled" | "labeled";
  sourceSubtype?: string | null;
  taskType?: string | null;
  scenarioId?: string | null;
  experimentId?: string | null;
  runnerId?: string | null;
  dataVersion?: number | null;
  taskVersion?: string | null;
  siteBuild?: string | null;
  catalogHash?: string | null;
  actorMetadata?: Record<string, string | number | boolean>;
}

interface RequestRow extends Partial<RequestPageLinkage> {
  requestId: string;
  sessionId: string;
  serverReceivedAt: string;
  appReceivedAt?: string; bodyParsedAt?: string; responseReadyAt?: string; responseFinishedAt?: string;
  appReceivedMonotonicNs?: string; responseFinishedMonotonicNs?: string;
  timingMethod?: string; serverTimestampSemantics?: string;
  clientRequestId?: string;
  method: string;
  path: string;
  routeTemplate?: string;
  queryKeys?: string[];
  requestParametersJson?: string;
  statusCode: number;
  durationMs: number;
  requestBytes?: number;
  responseBytes: number;
  protocol?: string;
  clientProtocol?: string;
  upstreamProtocol?: string;
  protocolSource?: string;
  sourceIp: string;
  userAgent: string;
  secChUa: string;
  secChUaPlatform: string;
  secChUaMobile?: string;
  accept?: string;
  acceptLanguage: string;
  contentType?: string;
  secFetchSite?: string;
  secFetchMode?: string;
  secFetchDest?: string;
  secFetchUser?: string;
  referer: string;
  origin: string;
  hasCookie?: boolean;
  hasAuthorization?: boolean;
}

interface EventRow {
  eventId: string;
  sessionId: string;
  pageViewId: string;
  sequence: number;
  eventType: string;
  clientTimestamp: string;
  serverReceivedAt: string;
  route: string;
  clientX: number | null;
  clientY: number | null;
  pageX: number | null;
  pageY: number | null;
  xRatio: number | null;
  yRatio: number | null;
  scrollX: number | null;
  scrollY: number | null;
  viewportWidth: number | null;
  viewportHeight: number | null;
  targetTrackId: string;
  actionName: string;
  payloadJson: string;
}

interface BrowserSnapshotRow {
  snapshotId: string; sessionId: string; pageViewId: string;
  clientTimestamp: string; serverReceivedAt: string; dataVersion: number;
  componentsJson: string;
}
interface TelemetryBatchRow {
  batchId: string; sessionId: string; pageViewId: string; batchSequence: number;
  firstSequence: number; lastSequence: number; dataVersion: number;
  sentAt: string; serverReceivedAt: string; retryCount: number; droppedJson: string;
  pointerSamplingJson?: string;
  deliveryJson?: string; duplicateCount?: number; rejectedCount?: number;
  submittedCount: number; acceptedCount: number;
}

const optionalString = { type: "UTF8", optional: true } as const;
const optionalDouble = { type: "DOUBLE", optional: true } as const;
const optionalInt64 = { type: "INT64", optional: true } as const;
const optionalBoolean = { type: "BOOLEAN", optional: true } as const;

const eventSchema = {
  event_id: { type: "UTF8" }, session_id: { type: "UTF8" },
  page_view_id: { type: "UTF8" }, sequence: { type: "INT64" }, event_type: { type: "UTF8" },
  event_dataset: { type: "UTF8" }, client_timestamp: { type: "UTF8" }, server_received_at: { type: "UTF8" },
  route: { type: "UTF8" }, client_x: optionalDouble, client_y: optionalDouble, page_x: optionalDouble,
  page_y: optionalDouble, x_ratio: optionalDouble, y_ratio: optionalDouble, scroll_x: optionalDouble,
  scroll_y: optionalDouble, viewport_width: optionalDouble, viewport_height: optionalDouble,
  target_track_id: optionalString, action_name: optionalString, payload_json: { type: "UTF8" },
  performance_now_ms: optionalDouble,
};

async function writeParquet(filePath: string, schemaDefinition: Record<string, unknown>, rows: Record<string, unknown>[]) {
  const schema = new parquet.ParquetSchema(schemaDefinition);
  const writer = await parquet.ParquetWriter.openFile(schema, filePath);
  try {
    for (const row of rows) await writer.appendRow(row);
  } finally {
    await writer.close();
  }
}

const EXPORT_RETENTION_MS = 60 * 60_000;

// 导出文件是短期下载产物；清理目录由组装层显式传入，不能自行读取其他平台配置。
async function cleanupStaleExports(exportDirectory: string) {
  const entries = await readdir(exportDirectory, { withFileTypes: true });
  const current = Date.now();
  await Promise.all(entries.filter((entry) => entry.isDirectory()).map(async (entry) => {
    const directory = path.join(exportDirectory, entry.name);
    const information = await stat(directory);
    if (current - information.mtimeMs >= EXPORT_RETENTION_MS) {
      await rm(directory, { recursive: true, force: true });
    }
  }));
}

async function createZipArchive(directory: string, batch: string, fileNames: string[]) {
  const name = `tracecart-export-${batch}.zip`;
  const target = path.join(directory, name);
  const output = createWriteStream(target);
  const archive = new ZipArchive({ zlib: { level: 9 } });
  const completed = new Promise<void>((resolve, reject) => {
    output.on("close", resolve);
    output.on("error", reject);
    archive.on("error", reject);
  });
  archive.pipe(output);
  for (const fileName of fileNames) archive.file(path.join(directory, fileName), { name: fileName });
  await archive.finalize();
  await completed;
  const information = await stat(target);
  await Promise.all(fileNames.map((fileName) => rm(path.join(directory, fileName), { force: true })));
  return { name, bytes: information.size };
}

/** 真值保留在任务/会话表，行为表仍通过会话 ID 关联，导出不改变研究数据。 */
export async function createParquetExport(exportDirectory: string, sessions: SessionRow[], source: {
  requests: RequestRow[];
  trajectories: EventRow[];
  browserSnapshots: BrowserSnapshotRow[];
  telemetryBatches: TelemetryBatchRow[];
  extraJsonl?: Record<string, unknown[]>;
}) {
  await mkdir(exportDirectory, { recursive: true });
  await cleanupStaleExports(exportDirectory);
  const batch = new Date().toISOString().replace(/[:.]/g, "-");
  const directory = path.join(exportDirectory, batch);
  await mkdir(directory, { recursive: true });

  const requests = source.requests;
  const trajectories = source.trajectories;
  const browserSnapshots = source.browserSnapshots;
  const telemetryBatches = source.telemetryBatches;

  const sessionRows = sessions.map((session) => ({
    session_id: session.sessionId,
    sample_id: session.sampleId ?? undefined,
    label: session.label ?? undefined,
    collection_task_id: session.collectionTaskId ?? undefined,
    started_at: session.startedAt,
    ended_at: session.endedAt,
    source_ip: session.sourceIp,
    user_agent: session.userAgent,
    request_count: session.requestCount,
    trajectory_count: session.trajectoryCount,
    collection_link_id: session.collectionLinkId ?? undefined,
    participant_id: session.participantId ?? undefined,
    nickname: session.nickname ?? undefined,
    capture_mode: session.captureMode ?? (session.label ? "labeled" : "unlabeled"),
    source_subtype: session.sourceSubtype ?? undefined,
    task_type: session.taskType ?? undefined,
    scenario_id: session.scenarioId ?? undefined,
    experiment_id: session.experimentId ?? undefined,
    runner_id: session.runnerId ?? undefined,
    data_version: session.dataVersion ?? 1,
    task_version: session.taskVersion ?? undefined,
    site_build: session.siteBuild ?? undefined,
    catalog_hash: session.catalogHash ?? undefined,
    actor_metadata_json: session.actorMetadata ? JSON.stringify(session.actorMetadata) : undefined,
  }));

  const requestRows = requests.map((row) => ({
    request_id: row.requestId,
    session_id: row.sessionId,
    server_received_at: row.serverReceivedAt,
    app_received_at: row.appReceivedAt, body_parsed_at: row.bodyParsedAt,
    response_ready_at: row.responseReadyAt, response_finished_at: row.responseFinishedAt,
    app_received_monotonic_ns: row.appReceivedMonotonicNs, response_finished_monotonic_ns: row.responseFinishedMonotonicNs,
    timing_method: row.timingMethod, server_timestamp_semantics: row.serverTimestampSemantics,
    client_request_id: row.clientRequestId || undefined,
    linkage_version: row.linkageVersion, linkage_evidence: row.linkageEvidence,
    document_id: row.documentId, page_view_id: row.pageViewId, previous_page_view_id: row.previousPageViewId,
    page_sequence: row.pageSequence, page_route: row.pageRoute, document_request_id: row.documentRequestId,
    client_request_sequence: row.clientRequestSequence, previous_client_request_id: row.previousClientRequestId,
    client_started_at: row.clientStartedAt, client_performance_now_ms: row.clientPerformanceNow,
    method: row.method,
    path: row.path,
    route_template: row.routeTemplate || undefined,
    query_keys_json: row.queryKeys?.length ? JSON.stringify(row.queryKeys) : undefined,
    request_parameters_json: row.requestParametersJson || undefined,
    status_code: row.statusCode,
    duration_ms: row.durationMs,
    request_bytes: row.requestBytes ?? undefined,
    response_bytes: row.responseBytes,
    protocol: row.protocol || undefined,
    client_protocol: row.clientProtocol || undefined,
    upstream_protocol: row.upstreamProtocol || undefined,
    protocol_source: row.protocolSource || undefined,
    source_ip_hash: row.sourceIp,
    user_agent: row.userAgent,
    sec_ch_ua: row.secChUa,
    sec_ch_ua_platform: row.secChUaPlatform,
    sec_ch_ua_mobile: row.secChUaMobile || undefined,
    accept: row.accept || undefined,
    accept_language: row.acceptLanguage,
    content_type: row.contentType || undefined,
    sec_fetch_site: row.secFetchSite || undefined,
    sec_fetch_mode: row.secFetchMode || undefined,
    sec_fetch_dest: row.secFetchDest || undefined,
    sec_fetch_user: row.secFetchUser || undefined,
    referer: row.referer,
    origin: row.origin,
    has_cookie: row.hasCookie ?? undefined,
    has_authorization: row.hasAuthorization ?? undefined,
  }));

  const trajectoryRows = trajectories.map((row) => ({
    event_id: row.eventId,
    session_id: row.sessionId,
    page_view_id: row.pageViewId,
    sequence: row.sequence,
    event_type: row.eventType,
    event_dataset: eventDataset(row.eventType),
    client_timestamp: row.clientTimestamp,
    server_received_at: row.serverReceivedAt,
    route: row.route,
    client_x: row.clientX ?? undefined,
    client_y: row.clientY ?? undefined,
    page_x: row.pageX ?? undefined,
    page_y: row.pageY ?? undefined,
    x_ratio: row.xRatio ?? undefined,
    y_ratio: row.yRatio ?? undefined,
    scroll_x: row.scrollX ?? undefined,
    scroll_y: row.scrollY ?? undefined,
    viewport_width: row.viewportWidth ?? undefined,
    viewport_height: row.viewportHeight ?? undefined,
    target_track_id: row.targetTrackId || undefined,
    action_name: row.actionName || undefined,
    payload_json: row.payloadJson,
    performance_now_ms: eventMonotonicMs(row.payloadJson),
  }));
  const snapshotRows = browserSnapshots.map((row) => ({
    snapshot_id: row.snapshotId, session_id: row.sessionId,
    page_view_id: row.pageViewId, client_timestamp: row.clientTimestamp,
    server_received_at: row.serverReceivedAt, data_version: row.dataVersion ?? 1, components_json: row.componentsJson,
  }));
  const batchRows = telemetryBatches.map((row) => ({
    batch_id: row.batchId, session_id: row.sessionId, page_view_id: row.pageViewId,
    batch_sequence: row.batchSequence, first_sequence: row.firstSequence, last_sequence: row.lastSequence,
    data_version: row.dataVersion ?? 1,
    sent_at: row.sentAt, server_received_at: row.serverReceivedAt, retry_count: row.retryCount,
    dropped_json: row.droppedJson, pointer_sampling_json: row.pointerSamplingJson || undefined,
    submitted_count: row.submittedCount, accepted_count: row.acceptedCount,
    delivery_json: row.deliveryJson || undefined, duplicate_count: row.duplicateCount, rejected_count: row.rejectedCount,
  }));
  const eventPartitions = [
    ["interaction_events.parquet", "interaction"],
    ["page_instances.parquet", "page"],
    ["business_events.parquet", "business"],
    ["client_network_events.parquet", "network"],
    ["performance_events.parquet", "performance"],
  ] as const;

  await writeParquet(path.join(directory, "sessions.parquet"), {
    session_id: { type: "UTF8" },
    sample_id: optionalString,
    label: optionalString,
    collection_task_id: optionalString,
    started_at: { type: "UTF8" },
    ended_at: { type: "UTF8" },
    source_ip: { type: "UTF8" },
    user_agent: { type: "UTF8" },
    request_count: { type: "INT64" },
    trajectory_count: { type: "INT64" },
    collection_link_id: optionalString,
    participant_id: optionalString,
    nickname: optionalString,
    capture_mode: { type: "UTF8" },
    source_subtype: optionalString,
    task_type: optionalString,
    scenario_id: optionalString,
    experiment_id: optionalString,
    runner_id: optionalString,
    data_version: { type: "INT32" },
    task_version: optionalString,
    site_build: optionalString,
    catalog_hash: optionalString,
    actor_metadata_json: optionalString,
  }, sessionRows);

  await writeParquet(path.join(directory, "requests.parquet"), {
    request_id: { type: "UTF8" },
    session_id: { type: "UTF8" },
    server_received_at: { type: "UTF8" },
    app_received_at: optionalString, body_parsed_at: optionalString,
    response_ready_at: optionalString, response_finished_at: optionalString,
    app_received_monotonic_ns: optionalString, response_finished_monotonic_ns: optionalString,
    timing_method: optionalString, server_timestamp_semantics: optionalString,
    client_request_id: optionalString,
    linkage_version: optionalInt64, linkage_evidence: optionalString,
    document_id: optionalString, page_view_id: optionalString, previous_page_view_id: optionalString,
    page_sequence: optionalInt64, page_route: optionalString, document_request_id: optionalString,
    client_request_sequence: optionalInt64, previous_client_request_id: optionalString,
    client_started_at: optionalString, client_performance_now_ms: optionalDouble,
    method: { type: "UTF8" },
    path: { type: "UTF8" },
    route_template: optionalString,
    query_keys_json: optionalString, request_parameters_json: optionalString,
    status_code: { type: "INT32" },
    duration_ms: { type: "DOUBLE" },
    request_bytes: optionalInt64,
    response_bytes: { type: "INT64" },
    protocol: optionalString,
    client_protocol: optionalString, upstream_protocol: optionalString, protocol_source: optionalString,
    source_ip_hash: { type: "UTF8" },
    user_agent: { type: "UTF8" },
    sec_ch_ua: { type: "UTF8" },
    sec_ch_ua_platform: { type: "UTF8" },
    sec_ch_ua_mobile: optionalString,
    accept: optionalString,
    accept_language: { type: "UTF8" },
    content_type: optionalString,
    sec_fetch_site: optionalString,
    sec_fetch_mode: optionalString,
    sec_fetch_dest: optionalString,
    sec_fetch_user: optionalString,
    referer: { type: "UTF8" },
    origin: { type: "UTF8" },
    has_cookie: optionalBoolean,
    has_authorization: optionalBoolean,
  }, requestRows);

  await writeParquet(path.join(directory, "trajectories.parquet"), eventSchema, trajectoryRows);
  const topology = observedRequestTopology(requests, trajectories);
  await writeParquet(path.join(directory, "page_views.parquet"), {
    session_id: { type: "UTF8" }, document_id: { type: "UTF8" }, page_view_id: { type: "UTF8" },
    page_route: optionalString, page_sequence: optionalInt64, previous_page_view_id: optionalString,
    document_request_id: optionalString,
  }, topology.pages);
  await writeParquet(path.join(directory, "request_edges.parquet"), {
    session_id: { type: "UTF8" }, document_id: { type: "UTF8" }, page_view_id: { type: "UTF8" },
    source_client_request_id: { type: "UTF8" }, target_client_request_id: { type: "UTF8" },
    relation: { type: "UTF8" }, evidence: { type: "UTF8" },
  }, topology.requestEdges);
  await writeParquet(path.join(directory, "page_edges.parquet"), {
    session_id: { type: "UTF8" }, document_id: { type: "UTF8" }, source_page_view_id: { type: "UTF8" },
    target_page_view_id: { type: "UTF8" }, relation: { type: "UTF8" }, evidence: { type: "UTF8" },
  }, topology.pageEdges);
  for (const [fileName, dataset] of eventPartitions) {
    await writeParquet(path.join(directory, fileName), eventSchema, trajectoryRows.filter((row) => row.event_dataset === dataset));
  }
  await writeParquet(path.join(directory, "browser_snapshots.parquet"), {
    snapshot_id: { type: "UTF8" }, session_id: { type: "UTF8" },
    page_view_id: { type: "UTF8" }, client_timestamp: { type: "UTF8" }, server_received_at: { type: "UTF8" },
    data_version: { type: "INT32" }, components_json: { type: "UTF8" },
  }, snapshotRows);
  await writeParquet(path.join(directory, "telemetry_batches.parquet"), {
    batch_id: { type: "UTF8" }, session_id: { type: "UTF8" }, page_view_id: { type: "UTF8" },
    batch_sequence: { type: "INT64" }, first_sequence: { type: "INT64" }, last_sequence: { type: "INT64" },
    data_version: { type: "INT32" }, sent_at: { type: "UTF8" },
    server_received_at: { type: "UTF8" }, retry_count: { type: "INT64" }, dropped_json: { type: "UTF8" },
    pointer_sampling_json: optionalString,
    delivery_json: optionalString, duplicate_count: optionalInt64, rejected_count: optionalInt64,
    submitted_count: { type: "INT64" }, accepted_count: { type: "INT64" },
  }, batchRows);

  const pointerAuditRows = pointerCaptureAudit(sessions.map(row => row.sessionId), trajectories, telemetryBatches);
  await writeParquet(path.join(directory, "pointer_capture_audit.parquet"), {
    session_id: { type: "UTF8" }, document_id: optionalString, capture_state: { type: "UTF8" },
    document_end_received: { type: "BOOLEAN" }, sequence_complete: { type: "BOOLEAN" },
    pointer_samples: { type: "INT64" }, timer_ticks: optionalInt64, observed_pointer_moves: optionalInt64,
    unknown_position_ticks: optionalInt64, hidden_ticks: optionalInt64, dropped_capacity: { type: "INT64" },
    timestamp_state: { type: "UTF8" }, measured_min_interval_ms: optionalDouble,
    measured_max_interval_ms: optionalDouble, measured_mean_interval_ms: optionalDouble,
  }, pointerAuditRows);

  const files = [
    { name: "page_views.parquet", rows: topology.pages.length },
    { name: "request_edges.parquet", rows: topology.requestEdges.length },
    { name: "page_edges.parquet", rows: topology.pageEdges.length },
    { name: "sessions.parquet", rows: sessionRows.length },
    { name: "requests.parquet", rows: requestRows.length },
    { name: "trajectories.parquet", rows: trajectoryRows.length },
    ...eventPartitions.map(([name, dataset]) => ({ name, rows: trajectoryRows.filter((row) => row.event_dataset === dataset).length })),
    { name: "browser_snapshots.parquet", rows: snapshotRows.length },
    { name: "telemetry_batches.parquet", rows: batchRows.length },
    { name: "pointer_capture_audit.parquet", rows: pointerAuditRows.length },
  ];
  for (const [name, rows] of Object.entries(source.extraJsonl ?? {})) {
    if (!/^[a-z_]+\.ndjson$/.test(name)) throw new Error("Invalid research export filename");
    await writeFile(path.join(directory, name), rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length ? "\n" : ""), "utf8");
    files.push({ name, rows: rows.length });
  }
  const archive = await createZipArchive(directory, batch, files.map((file) => file.name));

  return { batch, archive, files };
}
