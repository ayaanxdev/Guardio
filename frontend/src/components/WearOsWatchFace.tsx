import { useEffect, useState, type FormEvent } from "react";
import {
  Activity,
  AlertOctagon,
  CheckCircle2,
  HeartPulse,
  Loader2,
  Mic,
  Send,
  ShieldAlert,
  Square,
  Volume2,
  VolumeX,
} from "lucide-react";
import type {
  WatchLanguage,
  WatchMode,
  WatchOrbState,
  WatchTurnCaption,
} from "../hooks/useWatchVoice";
import type { WhisperModelState } from "../audio/whisperClient";
import { renderFormattedText } from "../utils/formatText";
import type { FamilyStatusResponse, ParentToolAction } from "../types";

interface WearOsWatchFaceProps {
  size?: "drawer" | "full";
  familyStatus: FamilyStatusResponse | null;
  orbState: WatchOrbState;
  watchMode: WatchMode;
  loopActive: boolean;
  language: WatchLanguage;
  onChangeLanguage: (lang: WatchLanguage) => void;
  muted: boolean;
  onToggleMute: () => void;
  micLevel: number;
  modelState: WhisperModelState;
  lastCaption: WatchTurnCaption | null;
  voiceHint: string | null;
  onStartCheckIn: () => void;
  onTriggerSos: () => void;
  onToggleOrb: () => void;
  onTapToSend: () => void;
  onEndLoop: () => void;
  onQuickImOkay: () => void;
  onSendText: (text: string) => Promise<void>;
}

function formatWatchToolBadge(action: ParentToolAction): string | null {
  if (action.ignored) return null;
  switch (action.tool) {
    case "create_reminder":
      return "Reminder Set";
    case "set_privacy_rule":
      return "Privacy Rule Added";
    case "confirm_wellbeing":
      return action.escalated ? "Family Escalated" : "Wellbeing Confirmed";
    case "trigger_family_escalation":
      return "Family Escalated";
    case "log_health_note":
      return "Health Note Logged";
    default:
      return action.tool.replace(/_/g, " ");
  }
}

export function WearOsWatchFace({
  size = "drawer",
  familyStatus,
  orbState,
  watchMode,
  loopActive,
  language,
  onChangeLanguage,
  muted,
  onToggleMute,
  micLevel,
  modelState,
  lastCaption,
  voiceHint,
  onStartCheckIn,
  onTriggerSos,
  onToggleOrb,
  onTapToSend,
  onEndLoop,
  onQuickImOkay,
  onSendText,
}: WearOsWatchFaceProps) {
  const [clockLabel, setClockLabel] = useState(() =>
    new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
  );
  const [fallbackText, setFallbackText] = useState("");

  useEffect(() => {
    const updateClock = () =>
      setClockLabel(
        new Date().toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        })
      );
    updateClock();
    const timer = window.setInterval(updateClock, 15000);
    return () => window.clearInterval(timer);
  }, []);

  const escalation =
    familyStatus?.mode === "alert" ? familyStatus.escalation : null;
  const isCheckingParent = escalation?.status === "checking_parent";
  const isSosActive =
    watchMode === "sos" ||
    (escalation !== null && escalation.incident_type === "fall") ||
    (escalation !== null && escalation.severity === "high");

  const toolBadges = (lastCaption?.actions ?? [])
    .map((act, idx) => {
      const label = formatWatchToolBadge(act);
      return label
        ? { key: `${act.tool}-${idx}`, label, tool: act.tool }
        : null;
    })
    .filter(
      (item): item is { key: string; label: string; tool: string } =>
        item !== null
    );

  const showModelBar =
    modelState.status === "loading" || modelState.status === "error";

  const frameSizeClass =
    size === "full"
      ? "w-[336px] min-h-[388px] sm:w-[378px] sm:min-h-[424px]"
      : "w-[308px] min-h-[354px]";

  const chassisGlowClass = isSosActive
    ? "ring-2 ring-red-500/55 shadow-[0_24px_60px_-10px_rgba(220,38,38,0.45),inset_0_1px_1px_rgba(255,255,255,0.22)]"
    : watchMode === "checkin" || isCheckingParent
      ? "ring-2 ring-amber-400/45 shadow-[0_24px_60px_-10px_rgba(217,119,6,0.32),inset_0_1px_1px_rgba(255,255,255,0.22)]"
      : orbState === "listening"
        ? "ring-2 ring-emerald-400/50 shadow-[0_24px_60px_-10px_rgba(16,185,129,0.35),inset_0_1px_1px_rgba(255,255,255,0.22)]"
        : "ring-1 ring-slate-500/35 shadow-[0_24px_56px_-12px_rgba(0,0,0,0.85),inset_0_1px_1px_rgba(255,255,255,0.2)]";

  const statusTone: "red" | "amber" | "green" = isSosActive
    ? "red"
    : watchMode === "checkin" ||
        isCheckingParent ||
        orbState === "thinking" ||
        orbState === "transcribing"
      ? "amber"
      : "green";

  const handleFallbackSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = fallbackText.trim();
    if (!trimmed) return;
    setFallbackText("");
    await onSendText(trimmed);
  };

  return (
    <div className="flex flex-col items-center gap-3.5">
      {/* Tactile Smartwatch Hardware Chassis + Digital Crown */}
      <div className="relative flex items-center justify-center py-2">
        {/* Top Fluoroelastomer Strap Lug */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-1.5 h-5 w-32 rounded-t-2xl border-x border-t border-slate-700/70 bg-gradient-to-b from-zinc-800 to-zinc-900 shadow-inner"
        />
        {/* Bottom Fluoroelastomer Strap Lug */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-1.5 h-5 w-32 rounded-b-2xl border-x border-b border-slate-700/70 bg-gradient-to-t from-zinc-800 to-zinc-900 shadow-inner"
        />

        {/* Side Digital Crown (Right Edge, Knurled) */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-[10px] top-[34%] h-12 w-[10px] -translate-y-1/2 rounded-r-md border border-slate-500/70 bg-[repeating-linear-gradient(to_bottom,#64748b_0px,#64748b_2px,#1e293b_2px,#1e293b_4px)] shadow-md"
        />
        {/* Secondary Side Action Button (Right Edge) */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-[6px] top-[56%] h-7 w-[6px] -translate-y-1/2 rounded-r-sm border border-slate-600/80 bg-gradient-to-b from-slate-500 via-slate-700 to-slate-800 shadow"
        />

        {/* Dark Slate/Charcoal Metallic Outer Bezel (rounded-[2.5rem]) */}
        <div
          className={`relative rounded-[2.5rem] border border-slate-600/50 bg-gradient-to-b from-slate-700/95 via-zinc-800 to-slate-900 p-[9px] transition-all duration-300 ${frameSizeClass} ${chassisGlowClass}`}
        >
          {/* Inner Chamfered Metallic Lip */}
          <div className="flex h-full w-full flex-col rounded-[2.05rem] bg-gradient-to-b from-zinc-950 via-black to-zinc-950 p-[3px] ring-1 ring-white/10">
            {/* Recessed OLED Display Face */}
            <div className="relative flex flex-1 flex-col items-center justify-between gap-2.5 overflow-hidden rounded-[1.88rem] border border-zinc-800/90 bg-[radial-gradient(circle_at_50%_18%,#11161d_0%,#06080b_55%,#020305_100%)] px-4 py-4 text-zinc-100 shadow-[inset_0_4px_20px_rgba(0,0,0,0.95)]">
              {/* Ambient SOS Pulse Overlay */}
              {isSosActive && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 animate-pulse bg-red-600/12"
                />
              )}

              {/* Top Status Bar: Clock + Guardio + Mute + Mode */}
              <div className="relative z-10 flex w-full flex-col items-center gap-1.5">
                <div className="flex w-full items-center justify-between px-1 text-[11px] font-semibold tracking-wider text-zinc-300">
                  <span className="font-mono tabular-nums text-emerald-400">
                    {clockLabel}
                  </span>
                  <span className="font-display text-xs font-semibold tracking-normal text-zinc-100">
                    Guardio
                  </span>
                  <button
                    type="button"
                    onClick={onToggleMute}
                    aria-label={muted ? "Unmute speaker" : "Mute speaker"}
                    className={`rounded-full p-1 transition ${
                      muted
                        ? "bg-zinc-800 text-zinc-400 hover:text-white"
                        : "bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30"
                    }`}
                  >
                    {muted ? (
                      <VolumeX className="h-3.5 w-3.5" />
                    ) : (
                      <Volume2 className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>

                {/* Mode Pill */}
                {isSosActive ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-red-500/25 px-3 py-0.5 text-[10px] font-bold uppercase tracking-wider text-red-200 ring-1 ring-red-400/50">
                    <ShieldAlert className="h-3 w-3 animate-pulse text-red-300" />
                    {escalation?.status === "waiting_contact"
                      ? `SOS · ${escalation.current_contact ?? "Rahul"} Alerted`
                      : escalation?.status === "failsafe_notify_all"
                        ? "SOS · All Family Alerted"
                        : "SOS · Are you okay?"}
                  </span>
                ) : watchMode === "checkin" || isCheckingParent ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 px-3 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-200 ring-1 ring-amber-400/45">
                    <HeartPulse className="h-3 w-3 text-amber-300" />
                    Hands-Free Check-In
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-3 py-0.5 text-[10px] font-semibold text-emerald-300 ring-1 ring-emerald-500/35">
                    <Activity className="h-3 w-3" />
                    {modelState.backend === "gemini"
                      ? "Gemini Voice · Ready"
                      : modelState.status === "ready"
                        ? `Voice STT (${modelState.backend?.toUpperCase() ?? "LIVE"})`
                        : "Quiet · All Normal"}
                  </span>
                )}
              </div>

              {/* First-Run Offline Whisper Model Progress Bar */}
              {showModelBar && (
                <div className="relative z-10 w-full rounded-xl border border-sky-500/30 bg-zinc-900/95 px-3 py-1.5">
                  <div className="flex items-center justify-between text-[10px] font-medium text-sky-200">
                    <span>
                      {modelState.status === "error"
                        ? "Voice model error"
                        : "Loading offline voice model..."}
                    </span>
                    <span className="font-mono tabular-nums">{modelState.progress}%</span>
                  </div>
                  <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                    <div
                      className={`h-full transition-all duration-200 ${
                        modelState.status === "error"
                          ? "bg-red-500"
                          : "bg-sky-400"
                      }`}
                      style={{ width: `${Math.max(4, modelState.progress)}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Central Talk Button with Live Pulsing Green/Amber/Red Status Ring */}
              <div className="relative z-10 flex flex-col items-center">
                <div className="relative flex h-24 w-24 items-center justify-center">
                  {/* Live Pulsing Outer Status Ring (Green / Amber / Red) */}
                  <span
                    aria-hidden="true"
                    className={`pointer-events-none absolute inset-0 rounded-full border-2 ${
                      statusTone === "red"
                        ? "animate-watch-ripple border-red-400/85"
                        : statusTone === "amber"
                          ? "animate-watch-ripple border-amber-400/85"
                          : orbState === "listening" || orbState === "speaking"
                            ? "animate-watch-ripple border-emerald-400/90"
                            : "animate-pulse border-emerald-400/45"
                    }`}
                  />
                  {/* Secondary Live Mic Volume Halo */}
                  {orbState === "listening" && (
                    <span
                      aria-hidden="true"
                      className={`pointer-events-none absolute inset-1 rounded-full transition-transform duration-75 ${
                        statusTone === "red"
                          ? "bg-red-500/25"
                          : statusTone === "amber"
                            ? "bg-amber-500/25"
                            : "bg-emerald-500/25"
                      }`}
                      style={{
                        transform: `scale(${1 + Math.min(0.42, micLevel * 0.6)})`,
                      }}
                    />
                  )}

                  <button
                    type="button"
                    onClick={onToggleOrb}
                    disabled={
                      orbState === "thinking" || orbState === "transcribing"
                    }
                    aria-label={
                      orbState === "listening"
                        ? "Tap to send voice"
                        : orbState === "speaking"
                          ? "Stop speaking"
                          : "Tap to talk to Guardio"
                    }
                    className={`relative flex h-20 w-20 items-center justify-center rounded-full transition-all duration-200 active:scale-[0.95] focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-black disabled:cursor-wait ${
                      statusTone === "red"
                        ? "bg-red-600/35 text-red-50 ring-2 ring-red-400 shadow-[0_0_30px_rgba(239,68,68,0.6)] hover:bg-red-600/45 focus-visible:ring-red-400"
                        : statusTone === "amber"
                          ? "bg-amber-500/25 text-amber-100 ring-2 ring-amber-400 shadow-[0_0_26px_rgba(245,158,11,0.48)] hover:bg-amber-500/35 focus-visible:ring-amber-400"
                          : orbState === "listening"
                            ? "animate-watch-orb bg-emerald-500/30 text-emerald-50 ring-2 ring-emerald-400 shadow-[0_0_28px_rgba(16,185,129,0.6)] focus-visible:ring-emerald-400"
                            : orbState === "speaking"
                              ? "bg-emerald-500/25 text-emerald-100 ring-2 ring-emerald-400/90 shadow-[0_0_24px_rgba(16,185,129,0.45)]"
                              : "bg-zinc-900 text-emerald-300 ring-2 ring-emerald-400/80 shadow-[0_0_20px_rgba(16,185,129,0.3)] hover:bg-zinc-800 focus-visible:ring-emerald-400"
                    }`}
                  >
                    {orbState === "thinking" || orbState === "transcribing" ? (
                      <Loader2 className="h-7 w-7 animate-spin" />
                    ) : orbState === "speaking" ? (
                      <div
                        className="flex h-7 items-center gap-1"
                        aria-hidden="true"
                      >
                        {[0, 0.12, 0.24, 0.36, 0.18].map((delay, index) => (
                          <span
                            key={index}
                            className={`animate-watch-wave h-6 w-1 rounded-full ${
                              statusTone === "red"
                                ? "bg-red-200"
                                : statusTone === "amber"
                                  ? "bg-amber-200"
                                  : "bg-emerald-300"
                            }`}
                            style={{ animationDelay: `${delay}s` }}
                          />
                        ))}
                      </div>
                    ) : (
                      <Mic className="h-7 w-7" />
                    )}
                  </button>
                </div>

                <p className="mt-1 text-[11px] font-semibold tracking-wide text-zinc-100">
                  {orbState === "idle" && "Tap to talk"}
                  {orbState === "listening" && "Listening… auto-sends"}
                  {orbState === "transcribing" &&
                    (modelState.backend === "gemini"
                      ? "Transcribing voice…"
                      : "Transcribing on device…")}
                  {orbState === "thinking" && "Guardio thinking…"}
                  {orbState === "speaking" && "Speaking…"}
                </p>
              </div>

              {/* High-Contrast Hindi / English Transcript Readout */}
              <div className="relative z-10 w-full">
                {lastCaption ? (
                  <div className="max-h-[96px] space-y-1.5 overflow-y-auto rounded-2xl border border-zinc-800 bg-zinc-950/95 px-3 py-2 text-left shadow-inner">
                    {lastCaption.userText && (
                      <p className="text-[11px] leading-snug text-zinc-200">
                        <span className="font-bold text-amber-300">Amma:</span>{" "}
                        {renderFormattedText(lastCaption.userText)}
                      </p>
                    )}
                    <p className="text-xs font-medium leading-snug text-white">
                      <span
                        className={`font-bold ${
                          statusTone === "red"
                            ? "text-red-300"
                            : statusTone === "amber"
                              ? "text-amber-300"
                              : "text-emerald-300"
                        }`}
                      >
                        Guardio:
                      </span>{" "}
                      {renderFormattedText(lastCaption.replyText)}
                    </p>
                    {toolBadges.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {toolBadges.map((badge) => (
                          <span
                            key={badge.key}
                            className={`rounded-full px-2 py-0.5 text-[9px] font-bold ${
                              badge.tool === "trigger_family_escalation" ||
                              badge.label === "Family Escalated"
                                ? "bg-red-500/25 text-red-200 ring-1 ring-red-400/50"
                                : "bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/40"
                            }`}
                          >
                            {badge.label}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/75 px-3 py-2 text-center">
                    <p className="text-[11px] font-medium text-zinc-200">
                      Hands-free Hindi, Hinglish &amp; English
                    </p>
                    <p className="mt-0.5 text-[10px] text-zinc-400">
                      Boliye: &ldquo;Main theek hoon&rdquo; ya &ldquo;Madad chahiye&rdquo;
                    </p>
                  </div>
                )}
              </div>

              {/* Bottom OLED Controls: Tap-to-send / End / Quick I'm Okay */}
              {(loopActive || orbState !== "idle" || isCheckingParent) && (
                <div className="relative z-10 flex flex-wrap items-center justify-center gap-1.5">
                  {orbState === "listening" && (
                    <button
                      type="button"
                      onClick={onTapToSend}
                      className="inline-flex items-center gap-1 rounded-full bg-emerald-500 px-3 py-1 text-[11px] font-bold text-zinc-950 shadow transition hover:bg-emerald-400 active:scale-[0.97]"
                    >
                      <Send className="h-3 w-3" />
                      Tap to send
                    </button>
                  )}

                  {(loopActive || orbState !== "idle") && (
                    <button
                      type="button"
                      onClick={onEndLoop}
                      className="inline-flex items-center gap-1 rounded-full bg-zinc-800 px-3 py-1 text-[11px] font-semibold text-zinc-200 ring-1 ring-zinc-700 transition hover:bg-zinc-700 active:scale-[0.97]"
                    >
                      <Square className="h-2.5 w-2.5 fill-current" />
                      End
                    </button>
                  )}

                  {isCheckingParent && orbState !== "listening" && (
                    <button
                      type="button"
                      onClick={onQuickImOkay}
                      disabled={
                        orbState === "thinking" || orbState === "transcribing"
                      }
                      className="inline-flex items-center gap-1 rounded-full bg-emerald-500 px-2.5 py-1 text-[10px] font-bold text-zinc-950 transition hover:bg-emerald-400 active:scale-[0.97] disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3 w-3" />
                      I&apos;m Okay
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Primary Wear OS Mode Controls */}
      <div className="grid w-full max-w-xs grid-cols-3 gap-2">
        <button
          type="button"
          onClick={onStartCheckIn}
          className={`flex flex-col items-center justify-center gap-1 rounded-2xl border px-2 py-2.5 text-xs font-semibold transition active:scale-[0.97] ${
            watchMode === "checkin"
              ? "border-amber-400/70 bg-amber-500/20 text-amber-200"
              : "border-zinc-800 bg-zinc-900 text-zinc-200 hover:border-amber-500/50 hover:bg-zinc-800"
          }`}
        >
          <HeartPulse className="h-4 w-4 text-amber-400" />
          <span>Start Check-In</span>
        </button>

        <button
          type="button"
          onClick={onToggleOrb}
          disabled={orbState === "thinking" || orbState === "transcribing"}
          className={`flex flex-col items-center justify-center gap-1 rounded-2xl border px-2 py-2.5 text-xs font-semibold transition active:scale-[0.97] disabled:opacity-50 ${
            watchMode === "talk" && orbState !== "idle"
              ? "border-emerald-400/70 bg-emerald-500/20 text-emerald-200"
              : "border-zinc-800 bg-zinc-900 text-zinc-200 hover:border-emerald-500/50 hover:bg-zinc-800"
          }`}
        >
          <Mic className="h-4 w-4 text-emerald-400" />
          <span>Talk</span>
        </button>

        <button
          type="button"
          onClick={onTriggerSos}
          className={`flex flex-col items-center justify-center gap-1 rounded-2xl border px-2 py-2.5 text-xs font-semibold transition active:scale-[0.97] ${
            isSosActive
              ? "border-red-400 bg-red-600/30 text-red-100 shadow-[0_0_18px_rgba(239,68,68,0.35)]"
              : "border-red-900/60 bg-red-950/40 text-red-200 hover:border-red-500/60 hover:bg-red-950/70"
          }`}
        >
          <AlertOctagon className="h-4 w-4 text-red-400" />
          <span>SOS / Fall</span>
        </button>
      </div>

      {/* Language Selector */}
      <div
        className="grid w-full max-w-xs grid-cols-3 gap-1 rounded-xl bg-zinc-900/90 p-1 ring-1 ring-zinc-800"
        role="group"
        aria-label="Speech language preference"
      >
        {(
          [
            { id: "auto", label: "Auto (EN/HI)" },
            { id: "hinglish", label: "Hinglish" },
            { id: "hindi", label: "Hindi" },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => onChangeLanguage(item.id)}
            className={`rounded-lg px-2 py-1 text-[10px] font-semibold transition ${
              language === item.id
                ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Fallback Text Input */}
      <form
        onSubmit={handleFallbackSubmit}
        className="flex w-full max-w-xs items-center gap-2 rounded-2xl border border-zinc-800 bg-zinc-900/90 px-3 py-1.5 focus-within:border-emerald-500/60"
      >
        <input
          type="text"
          value={fallbackText}
          onChange={(e) => setFallbackText(e.target.value)}
          disabled={orbState === "thinking" || orbState === "transcribing"}
          placeholder="Type fallback (English / Hindi / Hinglish)…"
          className="w-full bg-transparent text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={
            !fallbackText.trim() ||
            orbState === "thinking" ||
            orbState === "transcribing"
          }
          aria-label="Send fallback message"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-emerald-500 text-zinc-950 transition hover:bg-emerald-400 disabled:bg-zinc-800 disabled:text-zinc-500"
        >
          <Send className="h-3.5 w-3.5" />
        </button>
      </form>

      {voiceHint && (
        <p className="w-full max-w-xs truncate rounded-xl border border-amber-900/60 bg-amber-950/40 px-3 py-1.5 text-center text-[11px] text-amber-200">
          {voiceHint}
        </p>
      )}
    </div>
  );
}
