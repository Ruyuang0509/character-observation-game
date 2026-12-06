import type {
  ErrorCode,
  ErrorResponse,
} from "@cog/contracts";

type ContractRuleViolation = ErrorResponse["error"]["violations"][number];

export type ErrorDetails = Partial<Pick<
  ErrorResponse["error"],
  "run_id" | "decision_id" | "proposal_id" | "current_state_version" |
  "request_issue" | "budget_failure" | "restore_issues"
>>;

interface ErrorPolicy {
  readonly status: 400 | 404 | 409 | 410 | 413 | 422 | 423 | 429 | 500;
  readonly retryable: boolean;
  readonly hint: ErrorResponse["error"]["retry_hint"]["kind"];
  readonly message: string;
}

const POLICIES: Record<ErrorCode, ErrorPolicy> = {
  SCHEMA_INVALID: { status: 422, retryable: true, hint: "repair_output", message: "請求格式不符合資料契約。" },
  UNKNOWN_FIELD: { status: 422, retryable: true, hint: "repair_output", message: "請求含有不允許的欄位。" },
  VERSION_UNSUPPORTED: { status: 400, retryable: false, hint: "stop", message: "這個版本目前不支援。" },
  RUN_NOT_FOUND: { status: 404, retryable: false, hint: "none", message: "找不到這一局。" },
  DECISION_NOT_FOUND: { status: 404, retryable: false, hint: "none", message: "找不到這次決策。" },
  DECISION_EXPIRED: { status: 410, retryable: false, hint: "refetch_context", message: "決策租約已過期。" },
  DECISION_ALREADY_RESOLVED: { status: 409, retryable: false, hint: "none", message: "這次決策已經完成。" },
  IDEMPOTENCY_CONFLICT: { status: 409, retryable: false, hint: "stop", message: "同一提案編號對應到不同內容。" },
  CONTEXT_DIGEST_MISMATCH: { status: 409, retryable: false, hint: "refetch_context", message: "決策情境摘要不一致。" },
  STALE_CONTEXT: { status: 409, retryable: true, hint: "refetch_context", message: "提案讀取的實體已經改變。" },
  ILLEGAL_ACTION: { status: 422, retryable: true, hint: "repair_output", message: "提案不符合遊戲規則。" },
  TARGET_BUSY: { status: 409, retryable: true, hint: "repair_output", message: "目標目前已被占用。" },
  NO_PATH: { status: 422, retryable: true, hint: "repair_output", message: "目前沒有可行路徑。" },
  CONTENT_REJECTED: { status: 422, retryable: true, hint: "repair_output", message: "提案文字內容不合格。" },
  ATTEMPTS_EXHAUSTED: { status: 409, retryable: false, hint: "use_fallback", message: "這次決策的嘗試次數已用完。" },
  RUN_BUDGET_EXHAUSTED: { status: 429, retryable: false, hint: "stop", message: "本局預算已用完。" },
  RATE_LIMITED: { status: 429, retryable: true, hint: "wait_and_retry", message: "請求太頻繁，請稍後再試。" },
  RUN_LOCKED: { status: 423, retryable: false, hint: "none", message: "另一個分頁已接手這一局。" },
  INTERNAL: { status: 500, retryable: true, hint: "resend_same", message: "伺服器暫時無法完成請求。" },
};

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly violations: ContractRuleViolation[];
  readonly details: ErrorDetails;
  readonly attemptsLeft: number;
  readonly retryAfterMs: number | undefined;
  readonly retryable: boolean | undefined;
  readonly hint: ErrorPolicy["hint"] | undefined;
  readonly statusOverride: ErrorPolicy["status"] | undefined;

  constructor(
    code: ErrorCode,
    options: {
      readonly violations?: readonly ContractRuleViolation[];
      readonly details?: ErrorDetails;
      readonly attemptsLeft?: number;
      readonly retryAfterMs?: number;
      readonly retryable?: boolean;
      readonly hint?: ErrorPolicy["hint"];
      readonly status?: ErrorPolicy["status"];
    } = {},
  ) {
    super(POLICIES[code].message);
    this.code = code;
    this.violations = [...(options.violations ?? [])];
    this.details = options.details ?? {};
    this.attemptsLeft = options.attemptsLeft ?? 0;
    this.retryAfterMs = options.retryAfterMs;
    this.retryable = options.retryable;
    this.hint = options.hint;
    this.statusOverride = options.status;
  }
}

export function errorResponse(error: AppError, requestId: string): ErrorResponse {
  const policy = POLICIES[error.code];
  const details: ErrorDetails = {
    ...(error.details.run_id !== undefined && /^run_[0-9a-z]{10,32}$/u.test(error.details.run_id)
      ? { run_id: error.details.run_id }
      : {}),
    ...(error.details.decision_id !== undefined && /^dec_[0-9a-z]{10,32}$/u.test(error.details.decision_id)
      ? { decision_id: error.details.decision_id }
      : {}),
    ...(error.details.proposal_id !== undefined && /^prp_[0-9a-z]{10,32}$/u.test(error.details.proposal_id)
      ? { proposal_id: error.details.proposal_id }
      : {}),
    ...(error.details.current_state_version !== undefined && error.details.current_state_version >= 0
      ? { current_state_version: error.details.current_state_version }
      : {}),
    ...(error.details.request_issue !== undefined &&
        error.details.request_issue.code === "FIELD_COMBINATION" &&
        error.details.request_issue.request_pointer.startsWith("/")
      ? { request_issue: error.details.request_issue }
      : {}),
    ...(error.details.budget_failure !== undefined &&
        error.details.budget_failure.blocked_by.length > 0
      ? { budget_failure: error.details.budget_failure }
      : {}),
    ...(error.details.restore_issues !== undefined && error.details.restore_issues.length > 0
      ? { restore_issues: error.details.restore_issues }
      : {}),
  };
  return {
    schema_version: "cog.v1",
    request_id: requestId,
    error: {
      code: error.code,
      http_status: error.statusOverride ?? policy.status,
      message: policy.message,
      retryable: error.retryable ?? policy.retryable,
      retry_hint: {
        kind: error.hint ?? policy.hint,
        attempts_left: error.attemptsLeft,
        ...(error.retryAfterMs === undefined ? {} : { retry_after_ms: error.retryAfterMs }),
      },
      violations: error.violations.slice(0, 20) as ErrorResponse["error"]["violations"],
      ...details,
    },
  };
}

export function statusFor(error: AppError): number {
  return error.statusOverride ?? POLICIES[error.code].status;
}
