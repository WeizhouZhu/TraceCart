export type ReviewSource = "human" | "script" | "ai";
export interface ScenarioSummary {
  id: string;
  version: string;
  text: string;
}

export interface ReviewVerdict {
  status: string;
  checks: Record<string, boolean | null>;
  qualityChecks: Record<string, boolean>;
  qualityPassed: boolean;
  verifiedAt: string;
}

export interface ReviewTask {
  id: string;
  batchId: string;
  label: ReviewSource;
  sourceSubtype: string;
  scenarioId: string;
  issuedAt: string;
  dataVersion: number | null;
  taskVersion: string | null;
  taskRevision: number | null;
  taskNumber: string;
  sampleId: string;
  isValid: boolean;
  manualInvalidated: boolean;
  validityReason: string;
  validationState: "valid" | "invalid" | "unverified" | "stale" | "manual_invalidated";
  collectedAt: string | null;
  requestCount: number;
  trajectoryCount: number;
  ticket: { expiresAt: string; usedAt: string | null } | null;
  verdict: ReviewVerdict | null;
}

export interface ReviewSession {
  id: string;
  sampleId: string;
  startedAt: string;
  trajectoryCount: number;
}

export interface ReviewDetail {
  task: ReviewTask & { text: string; recoveryFault: string | null };
  sessions: ReviewSession[];
  contextReviews?: Record<string, unknown>[];
}

export interface ReviewPoint {
  at: number;
  x: number;
  y: number;
  kind: "move" | "click" | "down" | "up";
}

export interface ReviewPage {
  index: number;
  label: string;
  startAt: number;
  endAt: number;
  continuous: boolean;
  events: Record<string, number>;
  keyboardSearchSubmissions: number[];
  points: ReviewPoint[];
}

export interface ReviewTrajectory {
  pages: ReviewPage[];
  eventCount: number;
  truncated: boolean;
  search: { inputEvents: number; suggestionRequests: number; confirmedSubmissions: number; keywordRequests: number };
}
