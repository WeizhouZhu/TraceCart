// 可信签发入参白名单；未知字段直接拒绝，防止凭据混入采集元数据。
const ACTOR_METADATA_KEYS = new Set([
  "actorInstanceId", "framework", "frameworkVersion", "modelProvider", "modelName", "modelVersion",
  "perceptionMode", "actionMode", "topology", "promptVersion", "browserController", "browserControllerVersion",
  "scriptEngine", "scriptEngineVersion", "ruleSetVersion", "runtime", "runtimeVersion",
]);

function scalar(value: unknown) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") return value.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 240);
  return undefined;
}

export function sanitizeActorMetadata(input: unknown) {
  if (input == null) return { ok: true as const, value: undefined };
  if (typeof input !== "object" || Array.isArray(input)) return { ok: false as const, message: "actorMetadata 必须是对象" };
  const output: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!ACTOR_METADATA_KEYS.has(key)) return { ok: false as const, message: `actorMetadata 字段不受支持: ${key}` };
    const normalized = scalar(value);
    if (normalized === undefined) return { ok: false as const, message: `actorMetadata.${key} 必须是标量` };
    output[key] = normalized;
  }
  return { ok: true as const, value: Object.keys(output).length ? output : undefined };
}

