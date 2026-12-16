import Fastify from "fastify";
import { expect, test } from "vitest";
import { registerCollectionHooks } from "./hooks";
import { readRequestPageLinkage } from "./request-linkage";
import { browserRequestHeaders } from "../../contracts/browser-page";
import type { BrowserRequestContext } from "../../contracts/browser-page";
import type { StoredSession, TraceRequest } from "../../contracts/runtime";
import { createParquetExport } from "./export";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import parquet from "parquetjs-lite";

async function archiveRows(zip: Buffer, name: string, directory: string) {
  for (let offset = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])); offset >= 0 && zip.readUInt32LE(offset) === 0x02014b50;) {
    const length = zip.readUInt16LE(offset + 28), extra = zip.readUInt16LE(offset + 30), comment = zip.readUInt16LE(offset + 32);
    if (zip.subarray(offset + 46, offset + 46 + length).toString() === name) {
      const local = zip.readUInt32LE(offset + 42);
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const compressed = zip.subarray(start, start + zip.readUInt32LE(offset + 20));
      const target = path.join(directory, name);
      await writeFile(target, zip.readUInt16LE(offset + 10) === 8 ? inflateRawSync(compressed) : compressed);
      const reader = await parquet.ParquetReader.openFile(target);
      try {
        const cursor = reader.getCursor(), rows = [];
        for (let row = await cursor.next(); row; row = await cursor.next()) rows.push(row);
        return rows;
      } finally { await reader.close(); }
    }
    offset += 46 + length + extra + comment;
  }
  throw new Error(`Missing ${name}`);
}

test("document seed, subsequent API request and header validation preserve precise page identity", async () => {
  const rows: any[] = [];
  const app = Fastify();
  const session = { sessionId: "s", collectionTaskId: "t", requestCount: 0 } as StoredSession;
  registerCollectionHooks(app, { findCommerceSession: () => session,
    recordResearch: (_s, kind, data) => rows.push({ kind, data }), persistResearchSession: () => {},
    collectableRequest: () => true, now: () => new Date().toISOString(), hashIp: () => "hash" });
  app.addHook("onRequest", async (r: TraceRequest) => { r.traceSessionId = "s"; });
  app.get("/product/a", (_r, reply) => reply.type("text/html").send("<html><head></head><body>store</body></html>"));
  app.get("/api/store/catalog", () => ({ ok: true }));
  try {
    const html = await app.inject("/product/a");
    const seed = JSON.parse(decodeURIComponent(html.body.match(/name="browser-page-context" content="([^"]+)"/)![1]));
    expect(html.headers["cache-control"]).toBe("no-store");
    expect(rows[0].data).toMatchObject({ ...seed, linkageEvidence: "server_document" });
    expect(seed.documentRequestId).toBe(rows[0].data.requestId);
    const ctx: BrowserRequestContext = { ...seed, clientRequestId: crypto.randomUUID(),
      clientRequestSequence: 1, clientStartedAt: new Date().toISOString(), clientPerformanceNow: 12.5 };
    const headers = Object.fromEntries(browserRequestHeaders(ctx).entries());
    await app.inject({ url: "/api/store/catalog", headers });
    expect(rows[1].data).toMatchObject({ ...ctx, linkageEvidence: "client_headers", linkageVersion: 1 });
    const next = { ...ctx, clientRequestId: crypto.randomUUID(), previousClientRequestId: ctx.clientRequestId, clientRequestSequence: 2 };
    await app.inject({ url: "/api/store/catalog", headers: Object.fromEntries(browserRequestHeaders(next).entries()) });
    await app.inject("/api/store/catalog");
    expect(rows[3].data.linkageEvidence).toBe("unavailable");
    expect(rows[3].data.documentId).toBeUndefined();
    expect(readRequestPageLinkage({ ...headers, "x-browser-page-route": "%0D%0Aforged" }, ctx.clientRequestId)).toEqual({ linkageEvidence: "unavailable" });
    expect(readRequestPageLinkage({ ...headers, "x-browser-document-id": "bad" }, ctx.clientRequestId)).toEqual({ linkageEvidence: "unavailable" });
    const directory = await mkdtemp(path.join(tmpdir(), "request-linkage-export-"));
    try {
      const result = await createParquetExport(directory, [{ sessionId: "s", label: null, collectionTaskId: "t",
        startedAt: ctx.clientStartedAt, endedAt: ctx.clientStartedAt, sourceIp: "fixture", userAgent: "",
        requestCount: rows.length, trajectoryCount: 0 }],
      { requests: rows.map(r => r.data), trajectories: [], browserSnapshots: [], telemetryBatches: [] });
      const zip = await readFile(path.join(directory, result.batch, result.archive.name));
      const exported = await archiveRows(zip, "requests.parquet", directory);
      expect(exported.find(r => r.client_request_id === ctx.clientRequestId)).toMatchObject({
        document_id: seed.documentId, page_view_id: seed.pageViewId, document_request_id: seed.documentRequestId,
        linkage_evidence: "client_headers", client_started_at: ctx.clientStartedAt });
      expect((await archiveRows(zip, "page_views.parquet", directory))).toHaveLength(1);
      expect((await archiveRows(zip, "request_edges.parquet", directory))).toEqual([expect.objectContaining({
        source_client_request_id: ctx.clientRequestId, target_client_request_id: next.clientRequestId,
        relation: "same_page_start_order" })]);
      expect(await archiveRows(zip, "page_edges.parquet", directory)).toEqual([]);
    } finally { await rm(directory, { recursive: true, force: true }); }
  } finally { await app.close(); }
});
