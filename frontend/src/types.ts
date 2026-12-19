export type ViewTab = "Rahul" | "Priya" | "Amma" | "Eval";

export type FamilyMember = "Rahul" | "Priya";

export type TopicOption = "health" | "mood" | "reminders";

export type EscalationStatus =
  | "checking_parent"
  | "waiting_contact"
  | "failsafe_notify_all"
  | "resolved";

export interface Escalation {
  id: number;
  incident_type: string;
  status: EscalationStatus;
  current_contact_index: number;
  current_contact: string | null;
  next_timeout_at: string | null;
  severity: string | null;
  check_in_prompt: string | null;
  family_summary: string | null;
  responder: string | null;
  created_at: string;
}

export interface WatchTurnItem {
  id: number;
  speaker: "Amma" | "Guardio" | "System" | string;
  text: string;
  tool_badges: string[];
  source: string;
  created_at: string;
}

export interface WatchTranscriptResponse {
  turns: WatchTurnItem[];
  watch_transcript_redacted?: boolean;
}

export interface FamilyStatusResponse {
  mode: "quiet" | "alert";
  escalation: Escalation | null;
  contacts?: string[];
  emergency_number: string;
  watch_transcript?: WatchTurnItem[];
  watch_transcript_redacted?: boolean;
}

export interface HealthRecord {
  id: number;
  category: string;
  content: string;
  created_at: string;
}

export interface ReminderItem {
  id: number;
  text: string;
  due_at: string | null;
  after_wake_minutes: number | null;
  status: string;
}

export interface FamilyContextResponse {
  actor: string;
  status: "ok" | "private";
  health_records: HealthRecord[];
  reminders_status: "ok" | "private";
  active_reminder_count: number;
  reminders: ReminderItem[];
}

export interface PrivacyRuleItem {
  id: number;
  blocked_person: string;
  topic: string;
  effect: string;
  expires_at?: string | null;
}

export interface AuditLogItem {
  id: number;
  actor: string;
  action: string;
  topic: string;
  allowed: boolean;
  reason: string;
  created_at: string;
}

export interface ParentStateResponse {
  reminders: ReminderItem[];
  check_in: Escalation | null;
  privacy_rules: PrivacyRuleItem[];
  audit_logs: AuditLogItem[];
}

export interface ParentToolAction {
  tool: string;
  reminder_id?: number;
  text?: string;
  memory_id?: number;
  category?: string;
  rule_id?: number;
  blocked_person?: string;
  topic?: string;
  status?: string;
  escalated?: boolean;
  escalation_id?: number;
  notified_contact?: string;
  resolved_escalation_ids?: number[];
  ignored?: boolean;
}

export interface ParentTurnResponse {
  status: string;
  reply: string;
  actions: ParentToolAction[];
  tool_badges?: string[];
  provider_used?: string;
  model_used?: string;
  latency_ms?: number;
}

export interface FamilyAskResponse {
  status: "ok" | "private";
  answer: string;
  cited_record_ids: number[];
  provider_used?: string;
  model_used?: string;
  latency_ms?: number;
}

export interface MedicineScanResponse {
  status: string;
  answer: string;
  logged: boolean;
  detected_dosages?: string[];
  medical_disclaimer?: string;
  provider_used?: string;
  model_used?: string;
  latency_ms?: number;
}

export interface HealthCheckResponse {
  status: string;
  service: string;
  demo_mode?: boolean;
  offline_demo_active?: boolean;
}

export interface PipelineModelBreakdown {
  provider: string;
  model: string;
  count: number;
  p50_ms: number | null;
  p95_ms: number | null;
}

export interface PipelineTelemetryRow {
  pipeline: string;
  count: number;
  p50_ms: number | null;
  p95_ms: number | null;
  error_count: number;
  fallback_count: number;
  models: PipelineModelBreakdown[];
}

export interface AuditPersonStat {
  actor: string;
  total: number;
  allowed: number;
  blocked: number;
}

export interface AuditTopicStat {
  topic: string;
  total: number;
  allowed: number;
  blocked: number;
}

export interface EvalCaseResult {
  id: string;
  suite: string;
  title: string;
  passed: boolean;
  latency_ms: number;
  detail: string;
  error: string | null;
}

export interface EvalSuiteSummary {
  name: string;
  total: number;
  passed: number;
  failed: number;
}

export interface EvalReport {
  generated_at: string;
  mode: string;
  total_cases: number;
  passed_cases: number;
  failed_cases: number;
  pass_rate_pct: number;
  duration_ms: number;
  suites: EvalSuiteSummary[];
  cases: EvalCaseResult[];
  live_benchmark?: Record<string, unknown> | null;
}

export interface EvalSummaryResponse {
  telemetry: {
    total_events: number;
    sos_median_ms: number | null;
    pipelines: PipelineTelemetryRow[];
  };
  audit_stats: {
    total_checks: number;
    allowed_count: number;
    blocked_count: number;
    block_rate_pct: number;
    by_person: AuditPersonStat[];
    by_topic: AuditTopicStat[];
  };
  eval_report: EvalReport;
}
