/** 兼容冻结的旧版文本；新查询使用类型与整数版本两个独立字段。 */
export function numericTaskRevision(value: unknown): number | null {
  if (Number.isSafeInteger(value) && Number(value) > 0) return Number(value);
  if (typeof value !== "string") return null;
  const match = /-v([1-9]\d*)$/.exec(value);
  const version = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(version) ? version : null;
}
