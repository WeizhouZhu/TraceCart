/** 只提供正常业务请求，不向页面注入采集能力。 */
export interface HumanTask { text: string; answerRequired: boolean }
export interface ClaimResult { redirectTo: string; claimed: boolean }
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, credentials: "include", headers: {
    ...(init?.body == null ? {} : { "Content-Type": "application/json" }), ...init?.headers,
  } });
  if (!response.ok) {
    const body = await response.json().catch(() => ({ message: "请求失败" }));
    throw new Error(body.message ?? `请求失败（${response.status}）`);
  }
  return response.json() as Promise<T>;
}

export function getHumanTask() { return request<HumanTask>("/api/task"); }
export async function hasHumanTask(): Promise<boolean> {
  try { await getHumanTask(); return true; } catch { return false; }
}
export function claimTask(token: string) {
  return request<ClaimResult>("/api/claim", { method: "POST", body: JSON.stringify({ token }) });
}
