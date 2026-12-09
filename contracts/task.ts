// 任务数据契约：仅包含可共享的类型，不加载任何平台的服务实现。
import type { ActorLabel } from "./types";
export type ScenarioId = "compare" | "purchase" | "coupon" | "recovery_network" | "recovery_stock" | "recovery";
export type RecoveryFault = "network_error" | "out_of_stock";

export const MAX_TASK_TICKET_COUNT = 100;

export interface TaskTicket {
  taskInstanceId: string;
  url: string;
  expiresAt: string;
  task: { text: string; answerRequired: boolean };
  goal: TaskGoal;
}

export interface IssuedCoupon {
  id: string;
  amount: number;
}

export interface TaskInstance {
  id: string;
  batchId: string;
  label: ActorLabel;
  sourceSubtype: string;
  scenarioId: ScenarioId;
  taskVersion: string;
  runnerId: string | null;
  actorMetadata: Record<string, string | number | boolean> | null;
  siteBuild: string;
  catalogHash: string;
  subjectId: string | null;
  issuedAt: string;
  targetProductId: string | null;
  /** 新任务的前置目标数量；存量任务缺省按冻结规则解释。 */
  targetQuantity?: number;
  maxDurationSeconds?: number;
  foregroundRequired?: boolean;
  categoryId: string | null;
  recoveryFault: RecoveryFault | null;
  coupons: IssuedCoupon[];
  taskText: string;
}


/** 商城只接收执行条件，不依赖来源真值。 */
export type TaskExecution = Pick<TaskInstance, "id" | "scenarioId" | "recoveryFault" | "targetProductId" | "coupons">
  & Partial<Pick<TaskInstance, "targetQuantity" | "categoryId">>;

/** 生命周期记录名由可信编排和采集接收端共同使用，不能由执行者自报通过。 */
export const COLLECTION_STARTED_KIND = "collection_started";
export const COLLECTION_COMPLETED_KIND = "collection_completed";
export interface CollectionDocumentCompletion {
  documentId: string;
  finalSequence: number;
  eventCount: number;
}
export interface TaskGoal {
  targetProductId: string | null;
  targetQuantity: number;
  categoryId: string | null;
}
