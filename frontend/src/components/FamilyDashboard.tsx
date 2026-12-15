import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  BellRing,
  CheckCircle2,
  Clock,
  FastForward,
  FileText,
  Lock,
  MessageSquareText,
  PhoneCall,
  Send,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  UserX,
  Watch,
  Zap,
  Brain,
} from "lucide-react";
import { guardioApi } from "../api";
import type {
  AuditLogItem,
  Escalation,
  FamilyAskResponse,
  FamilyContextResponse,
  FamilyMember,
  FamilyStatusResponse,
  TopicOption,
  WatchTurnItem,
} from "../types";
import { renderFormattedText } from "../utils/formatText";

interface FamilyDashboardProps {
  activeMember: FamilyMember;
  familyStatus: FamilyStatusResponse | null;
  familyContext: FamilyContextResponse | null;
  contextLoading: boolean;
  auditLogs: AuditLogItem[];
  onRefreshAll: (withContext?: boolean) => Promise<void>;
  resetEpoch?: number;
  guidedStep2Nonce?: number;
}

const QUICK_QUESTIONS: Array<{ label: string; topic: TopicOption; question: string }> = [
  {
    label: "Amma's BP today?",
    topic: "health",
    question: "How is Amma's BP and health today?",
  },
  {
    label: "Pending reminders?",
    topic: "reminders",
    question: "What reminders does Amma have right now?",
  },
  {
    label: "Mood & wellbeing?",
    topic: "mood",
    question: "How has Amma been feeling today?",
  },
];

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function useCountdownSeconds(targetIso: string | null | undefined): number | null {
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);

  useEffect(() => {
    if (!targetIso) {
      setSecondsLeft(null);
      return;
    }

    const compute = () => {
      const diff = Math.max(
        0,
        Math.ceil((new Date(targetIso).getTime() - Date.now()) / 1000)
      );
      setSecondsLeft(diff);
    };

    compute();
    const timer = window.setInterval(compute, 1000);
    return () => window.clearInterval(timer);
  }, [targetIso]);

  return secondsLeft;
}

function getChainActiveIndex(esc: Escalation): number {
  if (esc.status === "checking_parent") return 0;
  if (esc.status === "waiting_contact") {
    return esc.current_contact === "Priya" || esc.current_contact_index === 1 ? 2 : 1;
  }
  if (esc.status === "failsafe_notify_all") return 3;
  return 3;
}

export function FamilyDashboard({
  activeMember,
  familyStatus,
  familyContext,
  contextLoading,
  auditLogs,
  onRefreshAll,
  resetEpoch = 0,
  guidedStep2Nonce = 0,
}: FamilyDashboardProps) {
  const [topic, setTopic] = useState<TopicOption>("health");
  const [qaProvider, setQaProvider] = useState<"gemini" | "nvidia">("gemini");
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [qaError, setQaError] = useState<string | null>(null);
  const [qaResult, setQaResult] = useState<FamilyAskResponse | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [polledTranscript, setPolledTranscript] = useState<WatchTurnItem[]>([]);
  const [highlightStep2, setHighlightStep2] = useState(false);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  const escalation = familyStatus?.mode === "alert" ? familyStatus.escalation : null;
  const countdown = useCountdownSeconds(escalation?.next_timeout_at);
  const watchTurns = familyStatus?.watch_transcript ?? polledTranscript;

  useEffect(() => {
    let active = true;
    const loadTranscript = async () => {
      try {
        const res = await guardioApi.getWatchTranscript(30);
        if (active) setPolledTranscript(res.turns);
      } catch {
        // ignore transient network errors; App.tsx handles offline state
      }
    };
    void loadTranscript();
    const timer = window.setInterval(() => {
      void loadTranscript();
    }, 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [watchTurns.length]);

  useEffect(() => {
    setQaResult(null);
    setQaError(null);
  }, [activeMember]);

  useEffect(() => {
    if (guidedStep2Nonce === 0) return;
    setTopic("health");
    setQuestion("How is Amma's BP and health today?");
    setHighlightStep2(true);
  }, [guidedStep2Nonce]);

  useEffect(() => {
    if (resetEpoch === 0) return;
    setQaResult(null);
    setQaError(null);
    setQuestion("");
    setPolledTranscript([]);
    setHighlightStep2(false);
  }, [resetEpoch]);

  const handleAsk = async (overrideTopic?: TopicOption, overrideQuestion?: string) => {
    const q = (overrideQuestion ?? question).trim();
    const t = overrideTopic ?? topic;
    if (!q) return;

    setHighlightStep2(false);
    setAsking(true);
    setQaError(null);
    try {
      const res = await guardioApi.askFamily(activeMember, t, q, qaProvider);
      setQaResult(res);
      await onRefreshAll(false);
    } catch (err) {
      setQaError(err instanceof Error ? err.message : "Could not fetch answer.");
    } finally {
      setAsking(false);
    }
  };

  const handleRespond = async (action: "accept" | "decline") => {
    if (!escalation) return;
    setActionBusy(true);
    setActionError(null);
    try {
      await guardioApi.respondToEscalation(escalation.id, activeMember, action);
      await onRefreshAll(true);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Action failed.");
    } finally {
      setActionBusy(false);
    }
  };

  const handleFastForward = async () => {
    setActionBusy(true);
    setActionError(null);
    try {
      await guardioApi.fastForwardTimeout(60);
      await onRefreshAll(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Fast-forward failed.");
    } finally {
      setActionBusy(false);
    }
  };

  const isPrivate = familyContext?.status === "private";
  const activeStepIndex = escalation ? getChainActiveIndex(escalation) : -1;

  const chainSteps = [
    { label: "1. Checking Amma", sub: "Tablet ping" },
    { label: "2. Rahul", sub: "Primary contact" },
    { label: "3. Priya", sub: "Backup contact" },
    { label: "4. Notify All", sub: "Failsafe alert" },
  ];

  return (
    <div className="space-y-6">
      {/* Top Row: Hero Status / Escalation Chain Tracker + Live Watch Transcript */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section
          className={`flex h-full flex-col justify-between rounded-3xl p-6 transition-all duration-300 sm:p-7 lg:col-span-8 ${
            escalation
              ? "border border-amber-300/90 bg-[#FDF8F1] shadow-[0_1px_2px_rgba(28,25,23,0.03),0_8px_24px_-12px_rgba(217,119,6,0.14)]"
              : "guardio-card"
          }`}
        >
        {!escalation ? (
          <div className="flex flex-col justify-between gap-6 md:flex-row md:items-center">
            <div className="flex items-start gap-5">
              {/* Breathing Forest/Sage Status Ring */}
              <div className="relative flex h-16 w-16 shrink-0 items-center justify-center">
                <span className="animate-breathe absolute inset-0 rounded-full bg-[#C5DDD1]/75" />
                <div className="animate-calm-ring relative flex h-12 w-12 items-center justify-center rounded-full bg-[#1B4D3E] text-white shadow-sm ring-1 ring-inset ring-white/15">
                  <ShieldCheck className="h-6 w-6" />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-[#C5DDD1] bg-[#EBF3EF] px-3 py-1 text-xs font-semibold text-[#1B4D3E]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#2D6A4F]" />
                    All Calm · Quiet Mode
                  </span>
                  <span className="text-xs font-medium text-[#6B655E]">
                    Viewing as {activeMember}
                  </span>
                </div>

                <h1 className="font-display text-2xl font-bold tracking-[-0.02em] text-[#1C1917] sm:text-[1.65rem]">
                  Amma&apos;s routine is peaceful today
                </h1>

                <p className="max-w-2xl text-sm leading-relaxed text-[#57524B]">
                  {familyContext && !isPrivate && familyContext.health_records.length > 0
                    ? <>Latest note: {renderFormattedText(familyContext.health_records[familyContext.health_records.length - 1].content)}</>
                    : "Morning check-in is normal and scheduled care reminders are quietly on track."}
                </p>

                <p className="inline-flex items-center gap-1.5 text-xs font-medium text-[#6B655E]">
                  <Shield className="h-3.5 w-3.5 text-[#2D6A4F]" />
                  No continuous surveillance — Guardio stays quiet until needed
                </p>
              </div>
            </div>

            <div className="grid shrink-0 grid-cols-2 gap-3 sm:flex sm:items-center">
              <div className="guardio-well min-w-[122px] rounded-2xl px-4 py-3 text-center">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#6B655E]">
                  Reminders
                </div>
                <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#1C1917]">
                  {familyContext?.active_reminder_count ?? "—"}
                </div>
              </div>
              <div className="guardio-well min-w-[122px] rounded-2xl px-4 py-3 text-center">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#6B655E]">
                  Privacy
                </div>
                <div className="mt-1.5 text-sm font-semibold text-[#1B4D3E]">
                  {isPrivate ? "Shield Active" : "Consent OK"}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            {/* Alert Header */}
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
              <div className="flex items-start gap-4">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-red-600 text-white shadow-sm">
                  <AlertTriangle className="h-6 w-6" />
                </div>
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-red-200 bg-red-50 px-3 py-1 text-xs font-bold uppercase tracking-wide text-red-700">
                      <BellRing className="h-3.5 w-3.5" />
                      Active Escalation · {escalation.incident_type.replace("_", " ")}
                    </span>
                    {escalation.severity && (
                      <span className="rounded-full border border-amber-200 bg-amber-100/80 px-2.5 py-1 text-xs font-semibold capitalize text-amber-900">
                        {escalation.severity} priority
                      </span>
                    )}
                    {countdown !== null && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-[#FFFDF9] px-2.5 py-1 font-mono text-xs font-semibold tabular-nums text-amber-900">
                        <Clock className="h-3.5 w-3.5" />
                        {countdown}s left
                      </span>
                    )}
                  </div>
                  <h1 className="font-display text-2xl font-bold tracking-[-0.02em] text-[#1C1917] sm:text-[1.65rem]">
                    {escalation.status === "checking_parent"
                      ? "Checking in with Amma first..."
                      : escalation.status === "failsafe_notify_all"
                        ? "Failsafe Activated — All Caregivers Alerted"
                        : `Waiting for ${escalation.current_contact ?? "Caregiver"} to respond`}
                  </h1>
                  <p className="text-sm leading-relaxed tabular-nums text-[#57524B]">
                    {escalation.family_summary
                      ? renderFormattedText(escalation.family_summary)
                      : "Guardio detected an urgent watch event and started the calm escalation chain."}
                  </p>
                </div>
              </div>

              {/* Emergency 112 Badge */}
              <a
                href={`tel:${familyStatus?.emergency_number || "112"}`}
                className="inline-flex shrink-0 items-center gap-2 self-start rounded-2xl border border-red-700/15 bg-red-600 px-4 py-2.5 text-sm font-bold tabular-nums text-white shadow-sm transition hover:bg-red-700 active:scale-[0.985]"
              >
                <PhoneCall className="h-4 w-4" />
                Emergency {familyStatus?.emergency_number || "112"}
              </a>
            </div>

            {/* Escalation Chain Tracker */}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
              {chainSteps.map((step, idx) => {
                const isDone = idx < activeStepIndex;
                const isCurrent = idx === activeStepIndex;
                return (
                  <div
                    key={step.label}
                    className={`rounded-2xl border px-4 py-3 transition-all ${
                      isCurrent
                        ? "border-amber-400 bg-white shadow-sm ring-1 ring-amber-300"
                        : isDone
                          ? "border-[#E5E0D8] bg-[#F2EFE9]/80 text-[#6B655E]"
                          : "border-[#E5E0D8] bg-white/75 text-[#6B655E]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`text-xs font-bold ${
                          isCurrent
                            ? "text-amber-900"
                            : isDone
                              ? "text-[#6B655E] line-through"
                              : "text-[#1C1917]"
                        }`}
                      >
                        {step.label}
                      </span>
                      {isCurrent && (
                        <span className="h-2 w-2 rounded-full bg-amber-600" />
                      )}
                      {isDone && (
                        <CheckCircle2 className="h-3.5 w-3.5 text-[#6B655E]" />
                      )}
                    </div>
                    <p className="mt-0.5 text-[11px] text-[#6B655E]">{step.sub}</p>
                  </div>
                );
              })}
            </div>

            {/* Caregiver Response Actions */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-amber-200/70 pt-4">
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => handleRespond("accept")}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#1B4D3E] px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-[#153E32] active:scale-[0.985] disabled:opacity-60"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  I&apos;ll Check on Her (Accept)
                </button>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => handleRespond("decline")}
                  className="inline-flex items-center gap-2 rounded-xl border border-[#E5E0D8] bg-white px-4 py-2.5 text-sm font-semibold text-[#57524B] shadow-sm transition hover:bg-[#F2EFE9] hover:text-[#1C1917] active:scale-[0.985] disabled:opacity-60"
                >
                  <UserX className="h-4 w-4" />
                  Can&apos;t Make It (Decline)
                </button>
              </div>

              <button
                type="button"
                disabled={actionBusy}
                onClick={handleFastForward}
                className="inline-flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-900 transition hover:bg-amber-100 active:scale-[0.985] disabled:opacity-60 sm:text-sm"
              >
                <FastForward className="h-4 w-4" />
                Fast-Forward Timeout
              </button>
            </div>

            {actionError && (
              <p className="text-xs font-medium text-red-700">{actionError}</p>
            )}
          </div>
        )}
        </section>

        {/* Compact Live Watch Transcript Card */}
        <section className="guardio-card flex h-full flex-col justify-between rounded-3xl p-5 lg:col-span-4">
          <div className="flex h-full flex-col">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#EBF3EF] text-[#1B4D3E]">
                  <Watch className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-bold tracking-[-0.01em] text-[#1C1917]">
                    Live Watch Transcript
                  </h2>
                  <p className="text-[11px] text-[#6B655E]">
                    Watch Sim &amp; /watch voice feed
                  </p>
                </div>
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#C5DDD1] bg-[#EBF3EF] px-2.5 py-0.5 text-[11px] font-semibold tabular-nums text-[#1B4D3E]">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#2D6A4F]" />
                Live · 3s
              </span>
            </div>

            {watchTurns.length === 0 ? (
              <div className="flex flex-1 min-h-[156px] items-center justify-center rounded-2xl border border-dashed border-[#E5E0D8] bg-[#F7F5F0]/70 p-4 text-center text-xs leading-relaxed text-[#6B655E]">
                No watch voice turns yet. Open Watch Sim or /watch to start a Check-In or SOS session.
              </div>
            ) : (
              <div className="max-h-[210px] space-y-2 overflow-y-auto pr-1">
                {watchTurns.slice(-12).map((turn) => {
                  const isAmma = turn.speaker === "Amma";
                  return (
                    <div
                      key={turn.id}
                      className={`rounded-2xl border px-3 py-2 text-xs ${
                        isAmma
                          ? "border-[#E5E0D8] bg-[#F7F5F0]"
                          : "border-[#C5DDD1]/80 bg-[#EBF3EF]/65"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`text-[11px] font-bold ${
                            isAmma ? "text-[#1C1917]" : "text-[#1B4D3E]"
                          }`}
                        >
                          {turn.speaker}
                        </span>
                        <span className="font-mono text-[10px] tabular-nums text-[#6B655E]">
                          {formatTime(turn.created_at)}
                        </span>
                      </div>
                      <p className="mt-0.5 leading-snug tabular-nums text-[#1C1917]">
                        {renderFormattedText(turn.text)}
                      </p>
                      {turn.tool_badges.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {turn.tool_badges.map((badge, idx) => (
                            <span
                              key={`${turn.id}-badge-${idx}`}
                              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                badge === "Family Escalated"
                                  ? "bg-red-100 text-red-800"
                                  : "bg-[#D8E8DF] text-[#1B4D3E]"
                              }`}
                            >
                              {badge}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
                <div ref={transcriptEndRef} />
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Bento Grid: Privacy Shield + Evidence Q&A */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Live Privacy Shield Bento Card */}
        <section
          className={`guardio-card relative flex h-full flex-col justify-between overflow-hidden rounded-3xl p-6 transition-all lg:col-span-5 ${
            highlightStep2 ? "ring-2 ring-amber-400/70" : ""
          }`}
        >
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div
                  className={`flex h-9 w-9 items-center justify-center rounded-xl ${
                    isPrivate
                      ? "bg-amber-50 text-amber-800"
                      : "bg-[#EBF3EF] text-[#1B4D3E]"
                  }`}
                >
                  {isPrivate ? (
                    <ShieldAlert className="h-5 w-5" />
                  ) : (
                    <ShieldCheck className="h-5 w-5" />
                  )}
                </div>
                <div>
                  <h2 className="text-base font-bold tracking-[-0.01em] text-[#1C1917]">
                    Live Privacy Shield
                  </h2>
                  <p className="text-xs text-[#6B655E]">
                    ConsentGuard check for {activeMember}
                  </p>
                </div>
              </div>

              <span
                className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                  isPrivate
                    ? "border-amber-200 bg-amber-50 text-amber-800"
                    : "border-[#C5DDD1] bg-[#EBF3EF] text-[#1B4D3E]"
                }`}
              >
                {contextLoading ? "Checking..." : isPrivate ? "Blocked" : "Allowed"}
              </span>
            </div>

            {isPrivate ? (
              /* Zero-Leakage Skeleton + Frosted Privacy Shield Overlay */
              <div className="relative min-h-[220px] overflow-hidden rounded-2xl border border-[#E5E0D8] bg-[#F7F5F0] p-4">
                <div className="space-y-3 select-none opacity-35 blur-[2px]" aria-hidden="true">
                  <div className="h-4 w-2/3 rounded-full bg-stone-300" />
                  <div className="h-14 w-full rounded-xl bg-stone-200" />
                  <div className="h-14 w-full rounded-xl bg-stone-200" />
                  <div className="h-4 w-1/2 rounded-full bg-stone-300" />
                </div>

                <div className="absolute inset-0 flex flex-col items-center justify-center bg-white/80 p-6 text-center backdrop-blur-md">
                  <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-200 bg-amber-50 text-amber-800 shadow-sm">
                    <Lock className="h-5 w-5" />
                  </div>
                  <p className="text-sm font-bold text-[#1C1917]">
                    Kept Private by Amma · Enforced by ConsentGuard
                  </p>
                  <p className="mt-1.5 max-w-xs text-xs leading-relaxed text-[#57524B]">
                    {activeMember} cannot view Amma&apos;s health notes. Zero records were sent to this view or to the AI.
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="guardio-well flex items-center justify-between rounded-2xl px-4 py-2.5">
                  <span className="text-xs font-semibold text-[#57524B]">
                    Active Care Reminders
                  </span>
                  <span className="rounded-lg border border-[#E4DDD0] bg-[#FFFDF9] px-2.5 py-0.5 font-mono text-sm font-semibold tabular-nums text-[#1B4D3E] shadow-sm">
                    {familyContext?.active_reminder_count ?? 0}
                  </span>
                </div>

                <div className="space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#6B655E]">
                    Approved Health &amp; Routine Notes
                  </div>
                  {familyContext && familyContext.health_records.length > 0 ? (
                    familyContext.health_records.map((rec) => (
                      <div
                        key={rec.id}
                        className="rounded-2xl border border-[#E4DDD0] bg-[#FAF6EE] p-3.5 transition-colors hover:border-[#C5DDD1]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 rounded-md border border-[#C5DDD1] bg-[#EBF3EF] px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-[#1B4D3E]">
                            <FileText className="h-3 w-3" />
                            [Record #{rec.id}] · <span className="capitalize">{rec.category}</span>
                          </span>
                          <span className="font-mono text-[11px] tabular-nums text-[#6B655E]">
                            {formatTime(rec.created_at)}
                          </span>
                        </div>
                        <p className="mt-1.5 text-sm leading-relaxed text-[#1C1917]">
                          {renderFormattedText(rec.content)}
                        </p>
                      </div>
                    ))
                  ) : (
                    <div className="rounded-2xl border border-dashed border-[#E5E0D8] p-4 text-center text-xs text-[#6B655E]">
                      No health notes logged yet today.
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="mt-4 border-t border-[#F0ECE4] pt-3 text-[11px] text-[#6B655E]">
            Deterministic SQLite check runs before any LLM context is built.
          </div>
        </section>

        {/* Evidence-Only Family Q&A Panel */}
        <section
          className={`guardio-card flex h-full flex-col justify-between rounded-3xl p-6 transition-all lg:col-span-7 ${
            highlightStep2 ? "ring-2 ring-[#1B4D3E]/35" : ""
          }`}
        >
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#F2EFE9] text-[#1C1917]">
                  <MessageSquareText className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold tracking-[-0.01em] text-[#1C1917]">
                    Evidence-Only Family Q&amp;A
                  </h2>
                  <p className="text-xs text-[#6B655E]">
                    Ask as {activeMember} ·{" "}
                    {qaProvider === "gemini"
                      ? "Gemini (Fast)"
                      : "Nemotron 3 Ultra"}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {/* Provider Toggle */}
                <div
                  role="group"
                  aria-label="Q&A model provider"
                  className="guardio-well flex items-center gap-1 rounded-xl p-1"
                >
                  <button
                    type="button"
                    onClick={() => setQaProvider("gemini")}
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                      qaProvider === "gemini"
                        ? "bg-white text-[#1C1917] shadow-sm"
                        : "text-[#6B655E] hover:text-[#1C1917]"
                    }`}
                  >
                    <Zap className="h-3 w-3 text-amber-600" />
                    Gemini (Fast)
                  </button>
                  <button
                    type="button"
                    onClick={() => setQaProvider("nvidia")}
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                      qaProvider === "nvidia"
                        ? "bg-white text-[#1C1917] shadow-sm"
                        : "text-[#6B655E] hover:text-[#1C1917]"
                    }`}
                  >
                    <Brain className="h-3 w-3 text-[#1B4D3E]" />
                    Nemotron 3 Ultra
                  </button>
                </div>

                {/* Topic Selector */}
                <div className="guardio-well flex items-center gap-1 rounded-xl p-1">
                  {(["health", "mood", "reminders"] as TopicOption[]).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setTopic(t)}
                      className={`rounded-lg px-3 py-1 text-xs font-semibold capitalize transition ${
                        topic === t
                          ? "bg-white text-[#1C1917] shadow-sm"
                          : "text-[#6B655E] hover:text-[#1C1917]"
                      }`}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* One-tap prompt chips */}
            <div className="flex flex-wrap gap-2">
              {QUICK_QUESTIONS.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  disabled={asking}
                  onClick={() => {
                    setTopic(item.topic);
                    setQuestion(item.question);
                    void handleAsk(item.topic, item.question);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#E5E0D8] bg-[#FAF8F4] px-3 py-1.5 text-xs font-medium text-[#1C1917] transition hover:border-[#C5DDD1] hover:bg-[#EBF3EF]/60 active:scale-[0.985] disabled:opacity-60"
                >
                  <Sparkles className="h-3 w-3 text-[#2D6A4F]" />
                  {item.label}
                </button>
              ))}
            </div>

              {highlightStep2 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#C5DDD1] bg-[#EBF3EF]/75 px-3.5 py-2 text-xs text-[#1B4D3E]">
                  <span className="font-semibold">
                    Step 2 · Tap &ldquo;Ask Guardio&rdquo; as Priya (Blocked), then switch to Family · Rahul above to compare.
                  </span>
                </div>
              )}

              {/* Question Input */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleAsk();
                }}
                className="flex flex-col gap-2.5 sm:flex-row"
              >
                <input
                  type="text"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder={`Ask as ${activeMember} about Amma's ${topic}...`}
                  className="flex-1 rounded-2xl border border-[#E4DDD0] bg-[#FAF6EE] px-4 py-3 text-sm text-[#1C1917] placeholder:text-[#8A837A] transition focus:border-[#1B4D3E] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1B4D3E]/15"
                />
                <button
                  type="submit"
                  disabled={asking || !question.trim()}
                  className={`inline-flex items-center justify-center gap-2 rounded-2xl px-5 py-3 text-sm font-semibold text-white shadow-sm transition active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-50 ${
                    highlightStep2
                      ? "bg-[#1B4D3E] ring-2 ring-[#1B4D3E]/30 hover:bg-[#153E32]"
                      : "bg-[#1C1917] hover:bg-stone-800"
                  }`}
                >
                  <Send className="h-4 w-4" />
                  {asking ? "Checking..." : "Ask Guardio"}
                </button>
              </form>

            {qaError && (
              <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700">
                {qaError}
              </div>
            )}

            {/* Answer Area */}
            {qaResult ? (
              <div
                className={`rounded-2xl border p-4 transition-all ${
                  qaResult.status === "private"
                    ? "border-amber-200 bg-amber-50/70"
                    : "border-[#C5DDD1] bg-[#EBF3EF]/45"
                }`}
              >
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                      qaResult.status === "private"
                        ? "bg-amber-100 text-amber-900"
                        : "bg-[#D8E8DF] text-[#1B4D3E]"
                    }`}
                  >
                    {qaResult.status === "private" ? (
                      <>
                        <Lock className="h-3 w-3" />
                        Private / Blocked
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="h-3 w-3" />
                        Evidence-Grounded Answer
                      </>
                    )}
                  </span>

                  {qaResult.cited_record_ids.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {qaResult.cited_record_ids.map((id) => (
                        <span
                          key={id}
                          className="rounded-md border border-[#C5DDD1] bg-[#FFFDF9] px-2.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-[#1B4D3E]"
                        >
                          [Record #{id}]
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <p className="text-sm leading-relaxed tabular-nums text-[#1C1917]">
                  {renderFormattedText(qaResult.answer)}
                </p>
              </div>
            ) : (
              <div className="rounded-2xl border border-dashed border-[#E5E0D8] bg-[#FAF8F4] p-5 text-center text-xs leading-relaxed text-[#6B655E]">
                Answers are grounded strictly in ConsentGuard-approved records with exact Record # citations.
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Recent Audit Feed Card */}
      <section className="guardio-card rounded-3xl p-6">
        <div className="mb-4 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold tracking-[-0.01em] text-[#1C1917]">
              Recent Privacy &amp; Access Audit Feed
            </h2>
            <p className="text-xs text-[#6B655E]">
              Immutable AuditLog of every ConsentGuard decision
            </p>
          </div>
          <span className="guardio-well rounded-full px-3 py-1 text-xs font-semibold tabular-nums text-[#57524B]">
            {auditLogs.length} checks
          </span>
        </div>

        {auditLogs.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-[#E5E0D8] p-4 text-center text-xs text-[#6B655E]">
            No family access checks logged yet. Switch views or ask a question above.
          </p>
        ) : (
          <div className="divide-y divide-[#F0ECE4]">
            {auditLogs.slice(0, 8).map((log) => (
              <div
                key={log.id}
                className="flex flex-wrap items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <span
                    className={`inline-flex min-w-[70px] shrink-0 items-center justify-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                      log.allowed
                        ? "border-[#C5DDD1] bg-[#EBF3EF] text-[#1B4D3E]"
                        : "border-amber-200 bg-amber-50 text-amber-800"
                    }`}
                  >
                    {log.allowed ? "Allowed" : "Blocked"}
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-[#1C1917]">
                      <span>{log.actor}</span>
                      <span className="text-stone-300">·</span>
                      <span className="capitalize text-[#57524B]">{log.topic}</span>
                      <span className="text-xs font-normal text-[#8A837A]">
                        ({log.action})
                      </span>
                    </div>
                    <p className="truncate text-xs text-[#6B655E]">{log.reason}</p>
                  </div>
                </div>

                <span className="shrink-0 font-mono text-xs tabular-nums text-[#6B655E]">
                  {formatTime(log.created_at)}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
