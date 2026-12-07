// 采集记录与判定契约，不暴露数据库连接或其他平台实现。
export type VerdictStatus = "passed" | "failed" | "incomplete" | "indeterminate" | "provenance_uncertain";

export interface TaskVerdict {
  taskId: string;
  status: VerdictStatus;
  checks: Record<string, boolean | null>;
  qualityChecks: Record<string, boolean>;
  qualityPassed: boolean;
  reasons: string[];
  verifiedAt: string;
}

export interface ResearchRecord {
  id: string;
  taskId: string;
  sessionId: string;
  kind: string;
  occurredAt: string;
  data: Record<string, unknown>;
}

