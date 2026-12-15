import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Clock,
  Cpu,
  Gauge,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wrench,
  XCircle,
} from "lucide-react";
import { guardioApi } from "../api";
import type { EvalReport, EvalSummaryResponse, PipelineTelemetryRow } from "../types";

interface EvalAuditViewProps {
  resetEpoch?: number;
  guidedStep3Nonce?: number;
}

const PIPELINE_META: Record<
  string,
  { label: string; description: string; defaultStack: string }
> = {
  sos_fast_path: {
    label: "SOS Fast-Path",
    description: "Multilingual distress regex + instant escalation",
    defaultStack: "python-deterministic",
  },
  voice_stt: {
    label: "Voice STT",
    description: "Server-side multimodal WAV transcription",
    defaultStack: "gemini-3.5-flash-lite",
  },
  voice_turn: {
    label: "Parent Voice Turn",
    description: "Tool-calling companion reply + language lock",
    defaultStack: "gemini-3.5-flash-lite / nemotron-3.5-lightning",
  },
  vision_medicine: {
    label: "Vision Medicine Scan",
    description: "1024px JPEG medicine strip reading",
    defaultStack: "gemini-3.5-flash-lite / nemotron-3.5-super-vl",
  },
  family_qa: {
    label: "Family Evidence Q&A",
    description: "ConsentGuard-filtered cited answers",
    defaultStack: "gemini-3.5-flash-lite / nemotron-3-ultra-550b",
  },
  tts_speak: {
    label: "Neural Voice TTS",
    description: "In-memory Indian MP3 synthesis + LRU cache",
    defaultStack: "edge-tts (hi-IN-Swara / en-IN-Neerja)",
  },
};

function formatMs(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "—";
  }
  return value < 10 ? `${value.toFixed(1)} ms` : `${Math.round(value)} ms`;
}

function formatTimestamp(iso: string | undefined): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return iso;
  }
}

function formatProviderTag(provider: string, model: string): string {
  if (provider === "python" || model === "python_sos_fastpath") {
    return "python-deterministic";
  }
  if (provider === "edge_tts") {
    return `edge-tts · ${model}`;
  }
  if (model.includes("nemotron-3-ultra-550b")) {
    return "nemotron-3-ultra-550b";
  }
  return model;
}

function getSuiteMedianSosMs(report: EvalReport | undefined): number | null {
  if (!report?.cases?.length) return null;
  const sosCaseTimes = report.cases
    .filter((c) => c.id.startsWith("B") && ["B1", "B2", "B3"].includes(c.id))
    .map((c) => c.latency_ms)
    .sort((a, b) => a - b);
  if (sosCaseTimes.length === 0) return null;
  const mid = Math.floor(sosCaseTimes.length / 2);
  return sosCaseTimes.length % 2 === 1
    ? sosCaseTimes[mid]
    : (sosCaseTimes[mid - 1] + sosCaseTimes[mid]) / 2;
}

export function EvalAuditView({
  resetEpoch = 0,
  guidedStep3Nonce = 0,
}: EvalAuditViewProps) {
  const [summary, setSummary] = useState<EvalSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [runningSuite, setRunningSuite] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [highlightRunSuite, setHighlightRunSuite] = useState(false);
  const auditRunnerRef = useRef<HTMLElement | null>(null);

  const loadSummary = useCallback(async () => {
    setError(null);
    try {
      const data = await guardioApi.getEvalSummary();
      setSummary(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load evaluation summary.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary, resetEpoch]);

  useEffect(() => {
    if (resetEpoch > 0) {
      setHighlightRunSuite(false);
    }
  }, [resetEpoch]);

  useEffect(() => {
    if (guidedStep3Nonce === 0) return;
    setHighlightRunSuite(true);
    auditRunnerRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "nearest",
    });
  }, [guidedStep3Nonce]);

  const handleRunSuite = async () => {
    setHighlightRunSuite(false);
    setRunningSuite(true);
    setError(null);
    try {
      const updatedReport = await guardioApi.runEvalSuite();
      setSummary((prev) =>
        prev
          ? { ...prev, eval_report: updatedReport }
          : prev
      );
      await loadSummary();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to run audit suite.");
    } finally {
      setRunningSuite(false);
    }
  };

  if (loading && !summary) {
    return (
      <div className="flex items-center justify-center rounded-3xl border border-[#E7E5E4] bg-white py-20 shadow-card">
        <div className="flex items-center gap-3 text-sm font-medium text-stone-500">
          <Loader2 className="h-5 w-5 animate-spin text-emerald-600" />
          <span>Loading telemetry, privacy audit stats, and evaluation suite...</span>
        </div>
      </div>
    );
  }

  const telemetry = summary?.telemetry;
  const auditStats = summary?.audit_stats;
  const report = summary?.eval_report;

  const liveSosMedian = telemetry?.sos_median_ms ?? null;
  const fallbackSuiteSosMedian = getSuiteMedianSosMs(report);
  const displaySosMedian = liveSosMedian ?? fallbackSuiteSosMedian;
  const sosUnderBudget = displaySosMedian !== null && displaySosMedian < 200;

  const pipelines: PipelineTelemetryRow[] = telemetry?.pipelines ?? [];

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="guardio-card flex flex-wrap items-center justify-between gap-4 rounded-3xl px-6 py-5">
        <div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#C5DDD1] bg-[#EBF3EF] px-2.5 py-0.5 text-xs font-semibold text-[#1B4D3E]">
              <ShieldCheck className="h-3.5 w-3.5" />
              Engineering Proof
            </span>
            <span className="text-xs font-medium text-[#6B655E]">
              Telemetry · Privacy Audit · Automated Eval
            </span>
          </div>
          <h1 className="font-display mt-1.5 text-2xl font-bold tracking-[-0.02em] text-[#1C1917] sm:text-[1.65rem]">
            Evaluation &amp; Privacy Audit
          </h1>
          <p className="mt-0.5 text-sm text-[#6B655E]">
            Live SQLite latencies, deterministic ConsentGuard receipts, and regression checks.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadSummary()}
          className="inline-flex items-center gap-2 rounded-xl border border-[#E5E0D8] bg-[#FAF8F4] px-3.5 py-2 text-xs font-semibold text-[#57524B] transition hover:border-stone-300 hover:bg-[#F2EFE9] hover:text-[#1C1917] active:scale-[0.985] sm:text-sm"
        >
          <RefreshCw className="h-4 w-4 text-[#6B655E]" />
          <span>Refresh Telemetry</span>
        </button>
      </div>

      {error && (
        <div className="flex items-center gap-2.5 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* 1) Top KPI Strip */}
      <section aria-label="Evaluation KPIs" className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {/* KPI 1: Total Audited Requests */}
        <div className="guardio-card flex h-full flex-col justify-between rounded-3xl p-5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#6B655E]">
              Audited Requests
            </span>
            <Activity className="h-4 w-4 text-[#2D6A4F]" />
          </div>
          <div className="mt-2.5 font-mono text-3xl font-semibold tabular-nums tracking-tight text-[#1C1917]">
            {auditStats?.total_checks ?? 0}
          </div>
          <p className="mt-1.5 font-mono text-xs tabular-nums text-[#6B655E]">
            {telemetry?.total_events ?? 0} pipeline telemetry events
          </p>
        </div>

        {/* KPI 2: ConsentGuard Block Rate */}
        <div className="guardio-card flex h-full flex-col justify-between rounded-3xl p-5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#6B655E]">
              ConsentGuard Block Rate
            </span>
            <ShieldAlert className="h-4 w-4 text-amber-700" />
          </div>
          <div className="mt-2.5 flex items-baseline gap-2">
            <span className="font-mono text-3xl font-semibold tabular-nums tracking-tight text-[#1C1917]">
              {auditStats ? `${auditStats.block_rate_pct.toFixed(1)}%` : "0.0%"}
            </span>
            <span className="rounded-full border border-[#E4DDD0] bg-[#FAF6EE] px-2 py-0.5 font-mono text-xs font-medium tabular-nums text-[#57524B]">
              {auditStats?.blocked_count ?? 0} blocked
            </span>
          </div>
          <p className="mt-1.5 font-mono text-xs tabular-nums text-[#6B655E]">
            {auditStats?.allowed_count ?? 0} allowed · 100% SQLite
          </p>
        </div>

        {/* KPI 3: SOS Fast-Path Median Latency */}
        <div className="guardio-card flex h-full flex-col justify-between rounded-3xl p-5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#6B655E]">
              SOS Fast-Path Median
            </span>
            <Gauge className="h-4 w-4 text-[#2D6A4F]" />
          </div>
          <div className="mt-2.5 flex items-center gap-2.5">
            <span className="font-mono text-3xl font-semibold tabular-nums tracking-tight text-[#1C1917]">
              {formatMs(displaySosMedian)}
            </span>
            <span
              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 font-mono text-xs font-semibold tabular-nums ${
                sosUnderBudget
                  ? "border-[#C5DDD1] bg-[#EBF3EF] text-[#1B4D3E]"
                  : "border-[#E4DDD0] bg-[#FAF6EE] text-[#6B655E]"
              }`}
            >
              &lt;200 ms
            </span>
          </div>
          <p className="mt-1.5 text-xs text-[#6B655E]">
            {liveSosMedian !== null
              ? "Live SOS telemetry median"
              : "Deterministic Suite B median"}
          </p>
        </div>

        {/* KPI 4: Deterministic Suite Pass Score */}
        <div className="guardio-card flex h-full flex-col justify-between rounded-3xl p-5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#6B655E]">
              Suite Pass Score
            </span>
            <CheckCircle2 className="h-4 w-4 text-[#2D6A4F]" />
          </div>
          <div className="mt-2.5 flex items-center gap-2.5">
            <span className="font-mono text-3xl font-semibold tabular-nums tracking-tight text-[#1C1917]">
              {report ? `${report.passed_cases} / ${report.total_cases}` : "—"}
            </span>
            {report && (
              <span
                className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold tabular-nums ${
                  report.failed_cases === 0
                    ? "border-[#C5DDD1] bg-[#EBF3EF] text-[#1B4D3E]"
                    : "border-red-200 bg-red-50 text-red-700"
                }`}
              >
                {report.failed_cases === 0 ? "Passing" : `${report.failed_cases} Failed`}
              </span>
            )}
          </div>
          <p className="mt-1.5 font-mono text-xs tabular-nums text-[#6B655E]">
            {report ? `Completed in ${report.duration_ms.toFixed(1)} ms` : "Run suite to verify"}
          </p>
        </div>
      </section>

      {/* 2) Pipeline Latency & Dual-Brain Telemetry Table */}
      <section className="guardio-card rounded-3xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold tracking-[-0.01em] text-[#1C1917] sm:text-lg">
              Pipeline Latency &amp; Dual-Brain Telemetry
            </h2>
            <p className="text-xs text-[#6B655E] sm:text-sm">
              Aggregated p50 / p95 latencies and active model routing per Guardio path.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5 text-xs">
            <span className="guardio-well rounded-full px-2.5 py-1 font-medium text-[#57524B]">
              Primary: gemini-3.5-flash-lite
            </span>
            <span className="guardio-well rounded-full px-2.5 py-1 font-medium text-[#57524B]">
              Fallback: nemotron-3-ultra-550b
            </span>
          </div>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-[#E5E0D8] text-[11px] font-semibold uppercase tracking-[0.06em] text-[#6B655E]">
                <th className="py-2.5 pr-4">Pipeline Stage</th>
                <th className="px-4 py-2.5">Active Provider / Model</th>
                <th className="px-4 py-2.5 text-right">Requests</th>
                <th className="px-4 py-2.5 text-right">p50</th>
                <th className="px-4 py-2.5 text-right">p95</th>
                <th className="pl-4 py-2.5 text-right">Fallbacks / Err</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0ECE4]">
              {pipelines.map((row) => {
                const meta = PIPELINE_META[row.pipeline] ?? {
                  label: row.pipeline,
                  description: "",
                  defaultStack: "—",
                };
                const hasTraffic = row.count > 0;
                return (
                  <tr key={row.pipeline} className="transition-colors hover:bg-[#FAF8F4]">
                    <td className="py-3 pr-4">
                      <div className="font-semibold text-[#1C1917]">{meta.label}</div>
                      <div className="text-xs text-[#6B655E]">{meta.description}</div>
                    </td>
                    <td className="px-4 py-3">
                      {row.models.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {row.models.map((m) => (
                            <span
                              key={`${m.provider}-${m.model}`}
                              className="inline-flex items-center gap-1 rounded-lg border border-[#C5DDD1] bg-[#EBF3EF]/80 px-2 py-0.5 font-mono text-xs font-medium tabular-nums text-[#1B4D3E]"
                            >
                              {formatProviderTag(m.provider, m.model)}
                              <span className="text-[#2D6A4F]">×{m.count}</span>
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="inline-flex items-center rounded-lg border border-[#E5E0D8] bg-[#FAF8F4] px-2 py-0.5 font-mono text-xs text-[#6B655E]">
                          {meta.defaultStack}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs font-semibold tabular-nums text-[#1C1917]">
                      {row.count}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs font-semibold tabular-nums text-[#1C1917]">
                      {hasTraffic ? formatMs(row.p50_ms) : "—"}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-[#57524B]">
                      {hasTraffic ? formatMs(row.p95_ms) : "—"}
                    </td>
                    <td className="pl-4 py-3 text-right text-xs tabular-nums">
                      {row.error_count > 0 ? (
                        <span className="rounded-full bg-red-50 px-2 py-0.5 font-semibold text-red-700">
                          {row.fallback_count} fb · {row.error_count} err
                        </span>
                      ) : row.fallback_count > 0 ? (
                        <span className="rounded-full bg-amber-50 px-2 py-0.5 font-semibold text-amber-800">
                          {row.fallback_count} fallback
                        </span>
                      ) : (
                        <span className="text-[#8A837A]">0 / 0</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Compact AuditLog Breakdown by Person & Topic */}
        {auditStats && (auditStats.by_person.length > 0 || auditStats.by_topic.length > 0) && (
          <div className="mt-5 grid grid-cols-1 gap-4 border-t border-[#E5E0D8] pt-4 md:grid-cols-2">
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#6B655E]">
                Audit Breakdown · By Person
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                {auditStats.by_person.map((p) => (
                  <div
                    key={p.actor}
                    className="guardio-well inline-flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs tabular-nums"
                  >
                    <span className="font-semibold text-[#1C1917]">{p.actor}</span>
                    <span className="font-medium text-[#1B4D3E]">{p.allowed} allowed</span>
                    <span className="text-stone-300">·</span>
                    <span className={p.blocked > 0 ? "font-semibold text-amber-800" : "text-[#6B655E]"}>
                      {p.blocked} blocked
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#6B655E]">
                Audit Breakdown · By Topic
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                {auditStats.by_topic.map((t) => (
                  <div
                    key={t.topic}
                    className="guardio-well inline-flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs tabular-nums"
                  >
                    <span className="font-semibold capitalize text-[#1C1917]">{t.topic}</span>
                    <span className="font-medium text-[#1B4D3E]">{t.allowed} allowed</span>
                    <span className="text-stone-300">·</span>
                    <span className={t.blocked > 0 ? "font-semibold text-amber-800" : "text-[#6B655E]"}>
                      {t.blocked} blocked
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* 3) Interactive Deterministic Audit Runner */}
      <section
        ref={auditRunnerRef}
        className={`guardio-card rounded-3xl p-6 transition-all ${
          highlightRunSuite ? "ring-2 ring-[#1B4D3E]/45" : ""
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-bold tracking-[-0.01em] text-[#1C1917] sm:text-lg">
              Interactive Deterministic Audit Runner
            </h2>
            <p className="text-xs text-[#6B655E] sm:text-sm">
              Runs Suites A, B, and C live in isolated in-memory SQLite (demo DB untouched).
            </p>
          </div>

          <div className="flex items-center gap-3">
            {report?.generated_at && (
              <span className="hidden items-center gap-1 font-mono text-xs tabular-nums text-[#6B655E] sm:inline-flex">
                <Clock className="h-3.5 w-3.5" />
                Last run: {formatTimestamp(report.generated_at)}
              </span>
            )}
            <button
              type="button"
              onClick={() => void handleRunSuite()}
              disabled={runningSuite}
              className={`inline-flex items-center gap-2 rounded-xl bg-[#1B4D3E] px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition-all hover:bg-[#153E32] active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-60 sm:text-sm ${
                highlightRunSuite ? "ring-4 ring-[#1B4D3E]/25" : ""
              }`}
            >
              {runningSuite ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Play className="h-4 w-4" />
              )}
              <span>{runningSuite ? "Running Audit Suite..." : "Run Live Audit Suite"}</span>
            </button>
          </div>
        </div>

        {/* Suite pills */}
        {report?.suites && report.suites.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-2">
            {report.suites.map((s) => (
              <div
                key={s.name}
                className="guardio-well inline-flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs font-medium text-[#1C1917]"
              >
                <span>{s.name}</span>
                <span
                  className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums ${
                    s.failed === 0
                      ? "bg-[#D8E8DF] text-[#1B4D3E]"
                      : "bg-red-100 text-red-800"
                  }`}
                >
                  {s.passed}/{s.total}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Per-case results */}
        <div className="mt-4 divide-y divide-[#F0ECE4] overflow-hidden rounded-2xl border border-[#E5E0D8]">
          {(report?.cases ?? []).map((testCase) => (
            <div
              key={testCase.id}
              className="flex flex-col gap-2 px-4 py-2.5 transition-colors hover:bg-[#FAF8F4] sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex items-start gap-3">
                <span className="mt-0.5 inline-flex h-6 w-9 shrink-0 items-center justify-center rounded-md border border-[#E5E0D8] bg-[#FAF8F4] font-mono text-xs font-semibold tabular-nums text-[#57524B]">
                  {testCase.id}
                </span>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-[#1C1917]">
                      {testCase.title}
                    </span>
                    <span className="text-[11px] font-medium text-[#8A837A]">
                      {testCase.suite}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-[#6B655E]">{testCase.detail}</p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-3 self-end sm:self-center">
                <span className="font-mono text-xs tabular-nums text-[#6B655E]">
                  {testCase.latency_ms.toFixed(2)} ms
                </span>
                {testCase.passed ? (
                  <span className="inline-flex min-w-[70px] items-center justify-center gap-1 rounded-full border border-[#C5DDD1] bg-[#EBF3EF] px-2.5 py-0.5 text-xs font-bold text-[#1B4D3E]">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    PASS
                  </span>
                ) : (
                  <span className="inline-flex min-w-[70px] items-center justify-center gap-1 rounded-full border border-red-200 bg-red-50 px-2.5 py-0.5 text-xs font-bold text-red-700">
                    <XCircle className="h-3.5 w-3.5" />
                    FAIL
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 4) Engineering Field Notes (Failure Modes & Fixes) */}
      <section aria-label="Engineering Field Notes">
        <div className="mb-3 flex items-center gap-2">
          <Wrench className="h-4 w-4 text-[#1B4D3E]" />
          <h2 className="text-base font-bold tracking-[-0.01em] text-[#1C1917] sm:text-lg">
            Engineering Field Notes · Failure Modes &amp; Fixes
          </h2>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <article className="guardio-card flex h-full flex-col rounded-3xl p-5">
            <div className="flex items-center gap-2 text-[#1B4D3E]">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <h3 className="text-sm font-bold text-[#1C1917]">
                Deterministic ConsentGuard
              </h3>
            </div>
            <div className="mt-3 space-y-2 text-xs leading-relaxed text-[#57524B]">
              <p>
                <span className="font-semibold text-[#1C1917]">Failure:</span>{" "}
                Prompt-only rules can leak restricted BP or medication notes when rephrased.
              </p>
              <p>
                <span className="font-semibold text-[#1B4D3E]">Fix:</span>{" "}
                <code className="rounded bg-[#F2EFE9] px-1 py-0.5 text-[11px]">ConsentGuard</code> evaluates{" "}
                <code className="rounded bg-[#F2EFE9] px-1 py-0.5 text-[11px]">ConsentRule</code> in SQLite and logs an{" "}
                <code className="rounded bg-[#F2EFE9] px-1 py-0.5 text-[11px]">AuditLog</code> row before any prompt is built.
              </p>
            </div>
          </article>

          <article className="guardio-card flex h-full flex-col rounded-3xl p-5">
            <div className="flex items-center gap-2 text-[#1B4D3E]">
              <Cpu className="h-4 w-4 shrink-0" />
              <h3 className="text-sm font-bold text-[#1C1917]">
                Dual-Brain + SOS Fast-Path
              </h3>
            </div>
            <div className="mt-3 space-y-2 text-xs leading-relaxed text-[#57524B]">
              <p>
                <span className="font-semibold text-[#1C1917]">Failure:</span>{" "}
                Routing every turn to a 550B reasoning model adds multi-second delay on urgent SOS phrases.
              </p>
              <p className="tabular-nums">
                <span className="font-semibold text-[#1B4D3E]">Fix:</span>{" "}
                Distress phrases hit a Python SOS bypass in &lt;200 ms; standard turns use{" "}
                <code className="rounded bg-[#F2EFE9] px-1 py-0.5 text-[11px]">gemini-3.5-flash-lite</code> with{" "}
                <code className="rounded bg-[#F2EFE9] px-1 py-0.5 text-[11px]">nemotron-3-ultra-550b</code> fallback.
              </p>
            </div>
          </article>

          <article className="guardio-card flex h-full flex-col rounded-3xl p-5">
            <div className="flex items-center gap-2 text-[#1B4D3E]">
              <Sparkles className="h-4 w-4 shrink-0" />
              <h3 className="text-sm font-bold text-[#1C1917]">
                Multimodal STT &amp; 1024px JPEG
              </h3>
            </div>
            <div className="mt-3 space-y-2 text-xs leading-relaxed text-[#57524B]">
              <p className="tabular-nums">
                <span className="font-semibold text-[#1C1917]">Failure:</span>{" "}
                ~200 MB browser Whisper downloads stalled cold starts and raw 12 MP strips timed out vision calls.
              </p>
              <p className="tabular-nums">
                <span className="font-semibold text-[#1B4D3E]">Fix:</span>{" "}
                Server-side Gemini multimodal{" "}
                <code className="rounded bg-[#F2EFE9] px-1 py-0.5 text-[11px]">input_audio</code> WAV STT plus{" "}
                <code className="rounded bg-[#F2EFE9] px-1 py-0.5 text-[11px]">1024px</code> JPEG compression (0.8 quality).
              </p>
            </div>
          </article>
        </div>
      </section>
    </div>
  );
}
