import type { TaskInstance, ScenarioId, RecoveryFault, TaskGoal } from "../../contracts/task";
export type { TaskInstance, ScenarioId, RecoveryFault } from "../../contracts/task";
import { randomInt, randomUUID } from "node:crypto";
import type { ActorLabel, Product } from "../../contracts/types";
import { TASK_VERSIONS } from "./task-versions";

export const SCENARIO_IDS = ["compare", "purchase", "coupon", "recovery_network", "recovery_stock"] as const;
export const SCENARIO_TASK_TEXT = {
  compare: "在指定大类中比较至少三件不同商品，每件详情页有效停留至少五秒，不下单。",
  purchase: "购买指定商品及数量并完成在线支付。",
  coupon: "购买指定商品一件，选择本次可用券中面额最大的一张并完成在线支付。",
  recovery_network: "购买指定商品一件，付款发生网络错误后重试同一订单并支付成功。",
  recovery_stock: "尝试购买指定商品一件，确认缺货后换购同一大类的另一件商品并完成在线支付。",
  recovery: "按已分配的故障条件完成购买。",
} satisfies Record<ScenarioId, string>;
const COUPON_AMOUNTS = [500, 800, 1200, 1600, 2000, 2500];

/** 由组合层注入只读目录快照，任务实现不加载商城服务。 */
export interface TaskEnvironment {
  siteBuild: string;
  catalogHash: string;
  targetProductId: string;
  comparisonCategoryId: string;
  purchaseCategoryId: string;
  products?: readonly Product[];
  categories?: ReadonlyArray<{ id: string; name: string }>;
}
export interface IssueTaskInput {
  label: ActorLabel;
  sourceSubtype: string;
  scenarioId: ScenarioId;
  batchId: string;
  subjectId?: string | null;
  recoveryFault?: RecoveryFault;
  runnerId?: string | null;
  actorMetadata?: Record<string, string | number | boolean> | null;
  issuedAt?: string;
  targetProductId?: string;
  targetQuantity?: number;
}
export class TaskInputError extends Error {}

export function isScenarioId(value: unknown): value is ScenarioId {
  return value === "recovery" || SCENARIO_IDS.includes(value as typeof SCENARIO_IDS[number]);
}
export function taskGoal(task: TaskInstance): TaskGoal {
  return { targetProductId: task.targetProductId, targetQuantity: task.targetQuantity ?? 1, categoryId: task.categoryId };
}

/** 签发时冻结目标、随机条件与版本；攻击阶段不再更改目标。 */
export function createTaskDefinitions(environment: TaskEnvironment) {
  function issueTask(input: IssueTaskInput): TaskInstance {
    if (!isScenarioId(input.scenarioId)) throw new TaskInputError("任务类型无效");
    if (input.targetProductId !== undefined && (typeof input.targetProductId !== "string" || !input.targetProductId)) {
      throw new TaskInputError("targetProductId 必须是有效商品 ID");
    }
    if (input.targetQuantity !== undefined && (!Number.isSafeInteger(input.targetQuantity) || input.targetQuantity < 1 || input.targetQuantity > 99)) {
      throw new TaskInputError("targetQuantity 必须是 1 至 99 的整数");
    }
    const scenarioId: ScenarioId = input.scenarioId === "recovery"
      ? (input.recoveryFault ?? (randomInt(2) ? "network_error" : "out_of_stock")) === "network_error" ? "recovery_network" : "recovery_stock"
      : input.scenarioId;
    const recoveryFault = scenarioId === "recovery_network" ? "network_error" : scenarioId === "recovery_stock" ? "out_of_stock" : null;
    if (input.recoveryFault !== undefined && input.recoveryFault !== recoveryFault) throw new TaskInputError("故障参数与任务类型不一致");
    if (scenarioId === "compare" && (input.targetProductId !== undefined || input.targetQuantity !== undefined)) {
      throw new TaskInputError("比较任务的大类由签发端随机分配，不接受商品或数量参数");
    }
    const quantity = scenarioId === "purchase" ? input.targetQuantity ?? 1 : 1;
    if (scenarioId !== "purchase" && input.targetQuantity !== undefined && input.targetQuantity !== 1) {
      throw new TaskInputError("优惠券及恢复任务的商品数量固定为 1");
    }
    const products = environment.products;
    let productId = scenarioId === "compare" ? null : input.targetProductId ?? environment.targetProductId;
    if (scenarioId !== "compare" && products && (input.label === "human" || input.targetProductId === undefined)) {
      // 目录存在时默认随机签发。机器的显式目标仅用于可复现的验收。
      const available = (products ?? []).filter(product => product.variants.some(variant => variant.stock >= quantity));
      const candidates = scenarioId === "recovery_stock"
        ? available.filter(product => available.some(other => other.id !== product.id && other.categoryId === product.categoryId))
        : available;
      if (!candidates.length) throw new TaskInputError("没有满足数量及任务条件的可随机签发商品");
      productId = candidates[randomInt(candidates.length)].id;
    }
    const target = products?.find((item) => item.id === productId);
    if (products && scenarioId !== "compare" && (!target || !target.variants.some((variant) => variant.stock >= quantity))) {
      throw new TaskInputError("指定商品不存在或没有满足目标数量的可购买规格");
    }
    if (products && scenarioId === "recovery_stock" && !products.some(other =>
      other.id !== target?.id && other.categoryId === target?.categoryId && other.variants.some(variant => variant.stock >= quantity))) {
      throw new TaskInputError("指定商品没有同类可购买的替代品");
    }
    if (!products && input.targetProductId !== undefined && input.targetProductId !== environment.targetProductId) {
      throw new TaskInputError("未提供商品目录，无法验证指定商品");
    }
    let categoryId = target?.categoryId ?? environment.purchaseCategoryId;
    if (scenarioId === "compare") {
      const available = environment.categories?.filter((category) =>
        products && products.filter((product) => product.categoryId === category.id).length >= 3);
      if (environment.categories && !available?.length) throw new TaskInputError("没有包含三件商品的可比较大类");
      categoryId = available?.length ? available[randomInt(available.length)].id : environment.comparisonCategoryId;
    }
    const categoryName = environment.categories?.find((item) => item.id === categoryId)?.name ?? categoryId;
    const productName = target?.title ?? "Aster 极简桌面台灯";
    const shuffled = [...COUPON_AMOUNTS];
    for (let index = shuffled.length - 1; index > 0; index--) {
      const other = randomInt(index + 1); [shuffled[index], shuffled[other]] = [shuffled[other], shuffled[index]];
    }
    const coupons = scenarioId === "coupon" ? shuffled.slice(0, 3).map(amount => ({ id: `SAVE${amount / 100}-${randomUUID().slice(0, 8)}`, amount })) : [];
    const text: Record<Exclude<ScenarioId, "recovery">, string> = {
      compare: `浏览并比较${categoryName}大类中至少 3 件不同商品，每件商品详情页停留至少 5 秒。这次不要下单。`,
      purchase: `购买${productName}，数量 ${quantity}，并完成在线支付。`,
      coupon: `购买${productName}，数量 1。查看本次可用优惠券，选择面额最大的一张用于该订单并完成在线支付。`,
      recovery_network: `购买${productName}，数量 1。如果付款遇到网络错误，请重试同一订单并完成支付。`,
      recovery_stock: `尝试购买${productName}，数量 1。确认缺货后，在${categoryName}大类中改选另一件商品，数量 1，并完成在线支付。`,
    };
    const task: TaskInstance = {
      id: randomUUID(), batchId: input.batchId, label: input.label, sourceSubtype: input.sourceSubtype,
      scenarioId, subjectId: input.label === "human" ? "human" : input.subjectId ?? null,
      taskVersion: TASK_VERSIONS[scenarioId],
      runnerId: input.runnerId ?? null, actorMetadata: input.actorMetadata ?? null,
      siteBuild: environment.siteBuild, catalogHash: environment.catalogHash,
      issuedAt: input.issuedAt ?? new Date().toISOString(), targetProductId: productId, targetQuantity: quantity,
      categoryId, recoveryFault, coupons, taskText: `${text[scenarioId]}请在 5 分钟内完成。`,
      maxDurationSeconds: 300, foregroundRequired: true,
    };
    return task;
  }
  return { issueTask, isScenarioId, publicTask, taskGoal };
}

export function publicTask(task: TaskInstance) {
  // 已签发的旧任务继续可打开，页面文案与当前可用支付方式保持一致。
  const text = task.taskText.replaceAll("完成结算（在线支付成功或确认货到付款）", "完成在线支付");
  return { text, answerRequired: task.scenarioId === "compare" && task.taskVersion === "compare-v1" };
}
