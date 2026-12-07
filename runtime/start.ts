// 启动入口只负责监听端口，平台业务由 app.ts 组合，便于隔离测试。
import { createApplication } from "./app";
import { DATA_DIR } from "./shared/storage";
const { app, clientRoot } = await createApplication();
const surface = process.env.TRACECART_SURFACE === "control" ? "control" : "storefront";
try {
  await app.listen({ port: Number(process.env.PORT ?? (surface === "control" ? 3101 : 3100)), host: process.env.HOST ?? "127.0.0.1" });
  app.log.info({ dataDir: DATA_DIR, clientRoot }, "TraceCart started");
} catch (error) {
  app.log.error(error);
  process.exitCode = 1;
  await app.close();
}
