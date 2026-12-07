export type ContextRow = { id: string; role: string; at: string; text: string; image?: string; phase: string };
type ObjectValue = Record<string, unknown>;
const obj = (v: unknown): ObjectValue => v && typeof v === "object" && !Array.isArray(v) ? v as ObjectValue : {};
function content(v: unknown): string {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map(part => obj(part).type === "text" ? String(obj(part).text ?? "") : "").filter(Boolean).join("\n");
  return "";
}
function imagePath(v: unknown) { const value = obj(v).path; return typeof value === "string" ? value : undefined; }

/** 展示归档公开消息，不读取私有推理字段，也不把页面文字当作模型输出。 */
export function contextRows(archive: unknown): ContextRow[] {
  const root = obj(archive); const rows: ContextRow[] = [];
  const add = (source: ObjectValue, id: string, role: string, text: string, image?: string) => rows.push({ id, role, text,
    at: typeof source.at === "string" ? source.at : "", phase: typeof source.phase === "string" ? source.phase : "", image });
  const context = Array.isArray(root.context) ? root.context : [];
  context.forEach((value, index) => {
    const row = obj(value); const id = String(index);
    if (row.kind === "gateway_request" && Array.isArray(row.messages)) row.messages.forEach((value, n) => {
      const message = obj(value); add(row, `${id}-${n}`, message.role === "system" ? "系统提示" : "任务与观察输入", content(message.content), imagePath(message.image));
    });
    if (row.kind === "gateway_response") add(row, id, "模型公开输出", content(row.content));
    if (row.kind === "observation") add(row, id, "页面观察", [row.title, row.url, row.visibleText].filter(v => typeof v === "string").join("\n"), imagePath(row.image));
    if (row.kind === "gateway_error" || row.kind === "gateway_cancelled") add(row, id, "调用状态", String(row.errorType ?? row.kind));
  });
  if (!context.length && Array.isArray(root.messages)) root.messages.forEach((value, index) => {
    const row = obj(value); add(row, String(index), row.role === "assistant" ? "模型公开输出" : row.role === "system" ? "系统提示" : "任务与观察输入", content(row.content));
  });
  if (Array.isArray(root.events)) root.events.forEach((value, index) => {
    const row = obj(value); if (row.event === "agent_action") add(row, `event-${index}`, "工具动作", JSON.stringify({ action: row.action, values: row.values }, null, 2));
  });
  return rows.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));
}

export function publicOutput(text: string): { label: string; text: string }[] {
  try {
    const value = obj(JSON.parse(text));
    const names: Record<string,string> = { action: "动作", reason: "依据", memory: "工作笔记", status: "结果", goal: "子目标", steps: "计划", approved: "复核判断" };
    if (!Object.keys(value).length) return [{ label: "正文", text }];
    return Object.entries(value).filter(([key]) => !/reasoning_content|chain_of_thought/i.test(key))
      .map(([key, value]) => ({ label: names[key] ?? key, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }));
  } catch { return [{ label: "正文", text }]; }
}

/** 截图只接受归档内PNG，不接受上下文提供的任意网络URL。 */
export function archivedPng(archive: unknown, path: string): string | undefined {
  const artifacts = obj(archive).artifacts;
  if (!Array.isArray(artifacts)) return;
  const item = artifacts.map(obj).find(item => item.path === path);
  const data = item?.base64;
  if (item?.mimeType !== "image/png" || typeof data !== "string" || data.length > 44 * 1024 * 1024
    || !data.startsWith("iVBORw0KGgo") || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return;
  return `data:image/png;base64,${data}`;
}
