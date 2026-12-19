import { useState } from "react";
import {
  Bell,
  Clock,
  Loader2,
  Lock,
  ShieldCheck,
  Square,
  Unlock,
  Volume2,
} from "lucide-react";
import { guardioApi } from "../api";
import type { ParentStateResponse } from "../types";

interface ParentStatusCardsProps {
  parentState: ParentStateResponse | null;
  largeText: boolean;
  speakingId: string | null;
  onSpeak: (text: string, itemId: string, force?: boolean) => Promise<void>;
  onStopSpeaking: () => void;
  onUnlockAudio: () => void;
  onRefreshAll: (withContext?: boolean) => Promise<void>;
}

function formatExpiry(iso: string): string {
  try {
    return new Date(iso).toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

export function ParentStatusCards({
  parentState,
  largeText,
  speakingId,
  onSpeak,
  onStopSpeaking,
  onUnlockAudio,
  onRefreshAll,
}: ParentStatusCardsProps) {
  const [removingRuleId, setRemovingRuleId] = useState<number | null>(null);
  const [ruleError, setRuleError] = useState<string | null>(null);

  const handleReadReminders = () => {
    onUnlockAudio();
    if (speakingId === "reminders") {
      onStopSpeaking();
      return;
    }
    const reminders = parentState?.reminders ?? [];
    if (reminders.length === 0) {
      void onSpeak(
        "Amma, abhi aapka koi pending reminder nahi hai.",
        "reminders",
        true
      );
      return;
    }
    const lines = reminders.map((rem, idx) => {
      const timing =
        rem.after_wake_minutes !== null
          ? `subah jagne ke ${rem.after_wake_minutes} minute baad`
          : rem.due_at
            ? `${new Date(rem.due_at).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              })} baje`
            : "";
      return `${idx + 1}. ${rem.text}${timing ? ` (${timing})` : ""}`;
    });
    const speech = `Amma, aapke ${reminders.length} reminders hain: ${lines.join(". ")}`;
    void onSpeak(speech, "reminders", true);
  };

  const handleRevokeRule = async (ruleId: number) => {
    setRemovingRuleId(ruleId);
    setRuleError(null);
    try {
      await guardioApi.deletePrivacyRule(ruleId);
      await onRefreshAll(true);
    } catch (err) {
      setRuleError(
        err instanceof Error
          ? err.message
          : "Privacy rule hatane mein dikkat aayi."
      );
    } finally {
      setRemovingRuleId(null);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
      {/* Meri Reminders */}
      <section className="guardio-card flex h-full flex-col rounded-3xl p-6">
        <div className="mb-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[#EBF3EF] text-[#1B4D3E]">
              <Bell className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold tracking-[-0.01em] text-[#1C1917]">
                Meri Reminders
              </h2>
              <p className="text-sm text-[#6B655E]">Aaj ke zaroori kaam</p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleReadReminders}
            className={`inline-flex min-h-[48px] items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold transition focus-visible:ring-2 focus-visible:ring-[#1B4D3E] focus-visible:ring-offset-2 active:scale-[0.985] ${
              speakingId === "reminders"
                ? "border-[#1B4D3E] bg-[#1B4D3E] text-white shadow-sm ring-2 ring-[#C5DDD1]"
                : "border-[#E5E0D8] bg-[#FAF8F4] text-[#1C1917] hover:border-[#C5DDD1] hover:bg-[#EBF3EF]/70"
            }`}
          >
            {speakingId === "reminders" ? (
              <>
                <Square className="h-3.5 w-3.5 fill-current" />
                Stop
              </>
            ) : (
              <>
                <Volume2 className="h-4 w-4" />
                Sunein
              </>
            )}
          </button>
        </div>

        {parentState && parentState.reminders.length > 0 ? (
          <div className="space-y-2.5">
            {parentState.reminders.map((rem) => (
              <div
                key={rem.id}
                className="guardio-well flex items-center justify-between gap-3 rounded-2xl px-4 py-3.5"
              >
                <div>
                  <p
                    className={`font-semibold tabular-nums text-[#1C1917] transition-[font-size] duration-200 ease-out ${
                      largeText ? "text-xl leading-snug" : "text-base"
                    }`}
                  >
                    {rem.text}
                  </p>
                  <p
                    className={`mt-0.5 font-mono tabular-nums text-[#6B655E] transition-[font-size] duration-200 ease-out ${
                      largeText ? "text-sm" : "text-xs"
                    }`}
                  >
                    {rem.after_wake_minutes !== null
                      ? `Subah jagne ke ${rem.after_wake_minutes} min baad`
                      : rem.due_at
                        ? `Time: ${new Date(rem.due_at).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}`
                        : "Scheduled"}
                  </p>
                </div>
                <span
                  className={`shrink-0 rounded-full border px-3 py-1 text-xs font-bold uppercase ${
                    rem.status === "triggered"
                      ? "border-amber-200 bg-amber-100 text-amber-900"
                      : "border-[#C5DDD1] bg-[#EBF3EF] text-[#1B4D3E]"
                  }`}
                >
                  {rem.status}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="rounded-2xl border border-dashed border-[#E5E0D8] p-4 text-sm text-[#6B655E]">
            Abhi koi pending reminder nahi hai.
          </p>
        )}
      </section>

      {/* Privacy Receipts & One-Tap Rule Revoke */}
      <section className="guardio-card flex h-full flex-col rounded-3xl p-6">
        <div className="mb-4 flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[#F2EFE9] text-[#1C1917]">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold tracking-[-0.01em] text-[#1C1917]">
              Privacy Receipts
            </h2>
            <p className="text-sm text-[#6B655E]">
              Aapke niyam aur kisne kya poocha
            </p>
          </div>
        </div>

        {ruleError && (
          <p className="mb-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
            {ruleError}
          </p>
        )}

        {/* Active Privacy Rules with 1-Tap Unblock / Remove */}
        {parentState && parentState.privacy_rules.length > 0 && (
          <div className="mb-4 space-y-2">
            {parentState.privacy_rules.map((rule) => {
              const isBusy = removingRuleId === rule.id;
              return (
                <div
                  key={rule.id}
                  className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-amber-200 bg-amber-50/90 px-3.5 py-2.5"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div
                      className={`inline-flex items-center gap-1.5 font-semibold text-amber-950 ${
                        largeText ? "text-base" : "text-sm"
                      }`}
                    >
                      <Lock className="h-4 w-4 shrink-0 text-amber-700" />
                      <span>
                        {rule.blocked_person} cannot see &ldquo;{rule.topic}&rdquo;
                      </span>
                    </div>
                    {rule.expires_at && (
                      <div className="inline-flex items-center gap-1 text-xs font-medium text-amber-800">
                        <Clock className="h-3.5 w-3.5 shrink-0" />
                        <span>Expires {formatExpiry(rule.expires_at)}</span>
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleRevokeRule(rule.id)}
                    className="inline-flex min-h-[48px] shrink-0 items-center gap-1.5 rounded-xl border border-amber-300 bg-white px-3.5 py-2 text-xs font-bold text-amber-900 shadow-sm transition hover:border-[#1B4D3E] hover:bg-[#EBF3EF] hover:text-[#1B4D3E] focus-visible:ring-2 focus-visible:ring-[#1B4D3E] focus-visible:ring-offset-2 active:scale-[0.985] disabled:opacity-60"
                  >
                    {isBusy ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Unlock className="h-4 w-4" />
                    )}
                    <span>{isBusy ? "Removing..." : "Unblock"}</span>
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {parentState && parentState.audit_logs.length > 0 ? (
          <div className="space-y-2">
            {parentState.audit_logs.slice(0, 5).map((log) => (
              <div
                key={log.id}
                className="guardio-well flex items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5 text-sm"
              >
                <span className="text-[#57524B]">
                  <strong className="text-[#1C1917]">{log.actor}</strong>{" "}
                  {log.action === "revoke_privacy_rule"
                    ? "unblocked"
                    : "asked about"}{" "}
                  <strong className="capitalize">{log.topic}</strong>
                </span>
                <span
                  className={`inline-flex min-w-[72px] shrink-0 items-center justify-center rounded-full border px-2.5 py-0.5 text-xs font-bold ${
                    log.allowed
                      ? "border-[#C5DDD1] bg-[#EBF3EF] text-[#1B4D3E]"
                      : "border-red-200 bg-red-50 text-red-700"
                  }`}
                >
                  {log.action === "revoke_privacy_rule"
                    ? "Revoked"
                    : log.allowed
                      ? "Shared"
                      : "Blocked"}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="rounded-2xl border border-dashed border-[#E5E0D8] p-4 text-sm text-[#6B655E]">
            Abhi kisi ne koi privacy check nahi kiya hai.
          </p>
        )}
      </section>
    </div>
  );
}
