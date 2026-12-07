import type { FastifyInstance } from "fastify";

export type Surface = "storefront" | "control";
export function surfaceAllows(surface: Surface, url: string) {
  const control = url.startsWith("/api/admin/") || url.startsWith("/api/collection/") || url === "/api/collect" || url === "/api/verify";
  return url === "/api/health" || (surface === "control" ? control : !control);
}

// Register only the selected process's routes, rather than exposing disabled handlers.
export function surfaceRoutes(app: FastifyInstance, surface: Surface): FastifyInstance {
  return new Proxy(app, { get(target, key) {
    const value = Reflect.get(target, key);
    if (["get", "post", "patch", "put", "delete"].includes(String(key))) {
      return (url: string, ...args: unknown[]) => {
        if (surfaceAllows(surface, url)) Reflect.apply(value, target, [url, ...args]);
        return target;
      };
    }
    return typeof value === "function" ? value.bind(target) : value;
  } });
}
