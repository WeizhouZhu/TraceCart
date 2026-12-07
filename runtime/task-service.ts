// 组合层把商城的目录与环境注入任务纯逻辑，三个项目之间不直接引用实现。
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import path from "node:path";
import { categories, products, getProductById, getProductBySlug } from "../commerce-platform/backend/catalog";
import { createTaskDefinitions, SCENARIO_IDS, SCENARIO_TASK_TEXT } from "../task-platform/backend/scenarios";
import { createTaskVerifier, createTaskBusinessVerifier } from "../task-platform/backend/verifier";
import { TASK_VERSIONS } from "../task-platform/backend/task-versions";
export type { RecoveryFault, TaskInstance, ScenarioId } from "../contracts/task";

export const { issueTask, publicTask, isScenarioId } = createTaskDefinitions({
  siteBuild: process.env.TRACECART_SITE_VERSION ?? path.basename(realpathSync(process.cwd())),
  catalogHash: createHash("sha256").update(JSON.stringify({ categories, products })).digest("hex"),
  // 前置签发从此目录快照验证目标，并冻结随机大类和任务参数。
  targetProductId: "product-12", comparisonCategoryId: "computing", purchaseCategoryId: "home",
  categories, products,
});
export const verifyTask = createTaskVerifier({ getProductById, getProductBySlug });
export const verifyBusinessTask = createTaskBusinessVerifier({ getProductById, getProductBySlug });
export const scenarioSummaries = SCENARIO_IDS.map((id) => ({ id, version: TASK_VERSIONS[id], text: SCENARIO_TASK_TEXT[id] }));
