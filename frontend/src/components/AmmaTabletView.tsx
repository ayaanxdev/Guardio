import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  Bell,
  CheckCircle2,
  HeartHandshake,
  Loader2,
  Lock,
  MessageCircleHeart,
  Mic,
  PhoneCall,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Unlock,
  User,
  Volume2,
  VolumeX,
} from "lucide-react";
import { guardioApi } from "../api";
import { useVoiceCapture } from "../hooks/useVoiceCapture";
import { useVoicePlayback } from "../hooks/useVoicePlayback";
import type { ParentStateResponse, ParentToolAction } from "../types";
import { renderFormattedText } from "../utils/formatText";
import {
  DEFAULT_MED_QUESTION,
  MedicineScanCard,
} from "./MedicineScanCard";
import { ParentStatusCards } from "./ParentStatusCards";

interface AmmaTabletViewProps {
  parentState: ParentStateResponse | null;
  onRefreshAll: (withContext?: boolean) => Promise<void>;
  resetEpoch?: number;
  guidedStep1Nonce?: number;
}

type TabletLanguageMode = "auto" | "hinglish" | "hindi";
type MicTarget = "chat" | "vision" | null;

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
  actions?: ParentToolAction[];
}

const PRIVACY_DEMO_CHIP = "Priya ko meri health ke baare mein mat batana";

const DEMO_CHIPS = [
  "Subah 8 baje BP tablet remind kar dena",
  PRIVACY_DEMO_CHIP,
  "Aaj thodi thakaan lag rahi hai",
];

const AUDIO_BAR_WEIGHTS = [0.42, 0.72, 1.0, 0.86, 1.0, 0.68, 0.45];

function formatBubbleTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function createWelcomeMessage(): ChatMessage {
  return {
    id: "welcome",
    role: "assistant",
    content:
      "Namaste Amma! Main Guardio hoon. Aap mujhse apni dawai, yaad dilane wali baatein, ya apni privacy ke baare mein aaram se baat kar sakti hain.",
    timestamp: new Date().toISOString(),
  };
}

interface InlineActionCardProps {
  action: ParentToolAction;
  unblockedRuleIds: Set<number>;
  undoBusyRuleId: number | null;
  onUndoPrivacyRule: (ruleId: number) => void;
}

function InlineActionCard({
  action,
  unblockedRuleIds,
  undoBusyRuleId,
  onUndoPrivacyRule,
}: InlineActionCardProps) {
  if (action.ignored) return null;

  if (action.tool === "create_reminder") {
    return (
      <div className="flex items-start justify-between gap-3 rounded-2xl border border-[#C5DDD1] bg-[#EBF3EF]/90 px-3.5 py-2.5 text-[#1C1917]">
        <div className="flex min-w-0 items-start gap-2.5">
          <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-[#1B4D3E] text-white">
            <Bell className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#1B4D3E]">
              Reminder Saved
            </div>
            <p className="mt-0.5 text-sm font-semibold leading-snug text-[#1C1917]">
              {action.text ?? "Reminder saved"}
            </p>
          </div>
        </div>
        <span className="shrink-0 rounded-full border border-[#C5DDD1] bg-white px-2.5 py-0.5 text-[11px] font-bold text-[#1B4D3E]">
          Scheduled
        </span>
      </div>
    );
  }

  if (action.tool === "set_privacy_rule") {
    const ruleId = action.rule_id;
    const isUnblocked =
      typeof ruleId === "number" && unblockedRuleIds.has(ruleId);
    const isBusy = typeof ruleId === "number" && undoBusyRuleId === ruleId;

    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50/95 px-3.5 py-2.5 text-amber-950">
        <div className="flex min-w-0 items-start gap-2.5">
          <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-amber-600 text-white">
            <Lock className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0">
            <div className="text-[11px] font-bold uppercase tracking-wider text-amber-800">
              {isUnblocked ? "Privacy Rule Removed" : "Privacy Rule Active"}
            </div>
            <p className="mt-0.5 text-sm font-semibold leading-snug text-amber-950">
              {isUnblocked
                ? `${action.blocked_person ?? "Family member"} can now view "${action.topic ?? "topic"}"`
                : `Blocked ${action.blocked_person ?? "member"} from "${action.topic ?? "topic"}"`}
            </p>
          </div>
        </div>

        {typeof ruleId === "number" && (
          <button
            type="button"
            disabled={isUnblocked || isBusy}
            onClick={() => onUndoPrivacyRule(ruleId)}
            className={`inline-flex min-h-[48px] shrink-0 items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold transition focus-visible:ring-2 focus-visible:ring-[#1B4D3E] focus-visible:ring-offset-2 active:scale-[0.985] ${
              isUnblocked
                ? "cursor-default border-[#C5DDD1] bg-[#EBF3EF] text-[#1B4D3E]"
                : "border-amber-300 bg-white text-amber-900 shadow-sm hover:border-[#1B4D3E] hover:bg-[#EBF3EF] hover:text-[#1B4D3E] disabled:opacity-60"
            }`}
          >
            {isBusy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : isUnblocked ? (
              <CheckCircle2 className="h-4 w-4" />
            ) : (
              <Unlock className="h-4 w-4" />
            )}
            <span>
              {isBusy ? "Removing..." : isUnblocked ? "Unblocked" : "Undo / Unblock"}
            </span>
          </button>
        )}
      </div>
    );
  }

  if (
    action.tool === "trigger_family_escalation" ||
    (action.tool === "confirm_wellbeing" && action.escalated)
  ) {
    const notified =
      action.notified_contact === "all"
        ? "All Family Contacts"
        : action.notified_contact || "Rahul";
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-red-300 bg-red-50 px-3.5 py-3 text-red-950 shadow-sm">
        <div className="flex min-w-0 items-start gap-2.5">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-red-600 text-white">
            <ShieldAlert className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="text-[11px] font-extrabold uppercase tracking-wider text-red-700">
              SOS Alert Sent
            </div>
            <p className="mt-0.5 text-sm font-bold leading-snug text-red-950">
              Notified {notified} immediately.
            </p>
          </div>
        </div>

        <a
          href="tel:112"
          className="inline-flex min-h-[48px] shrink-0 items-center gap-2 rounded-xl bg-red-600 px-4 py-2 text-sm font-extrabold text-white shadow-sm transition hover:bg-red-700 focus-visible:ring-2 focus-visible:ring-red-600 focus-visible:ring-offset-2 active:scale-[0.985]"
        >
          <PhoneCall className="h-4 w-4" />
          Emergency 112
        </a>
      </div>
    );
  }

  if (action.tool === "log_health_note") {
    return (
      <div className="inline-flex items-center gap-2 rounded-2xl border border-[#C5DDD1] bg-[#EBF3EF]/85 px-3 py-2 text-xs font-semibold text-[#1B4D3E]">
        <Sparkles className="h-3.5 w-3.5 shrink-0" />
        <span>Health Note Logged ({action.category ?? "health"})</span>
      </div>
    );
  }

  if (action.tool === "confirm_wellbeing") {
    return (
      <div className="inline-flex items-center gap-2 rounded-2xl border border-[#C5DDD1] bg-[#EBF3EF]/85 px-3 py-2 text-xs font-semibold text-[#1B4D3E]">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
        <span>Wellbeing Confirmed · Family Alert Cleared</span>
      </div>
    );
  }

  return (
    <div className="inline-flex items-center gap-2 rounded-2xl border border-[#E4DDD0] bg-[#FAF6EE] px-3 py-1.5 text-xs font-semibold text-[#57524B]">
      <Sparkles className="h-3.5 w-3.5 shrink-0" />
      <span>{action.tool.replace(/_/g, " ")}</span>
    </div>
  );
}

export function AmmaTabletView({
  parentState,
  onRefreshAll,
  resetEpoch = 0,
  guidedStep1Nonce = 0,
}: AmmaTabletViewProps) {
  const playback = useVoicePlayback();
  const capture = useVoiceCapture();

  const [messages, setMessages] = useState<ChatMessage[]>(() => [
    createWelcomeMessage(),
  ]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [highlightPrivacyPrompt, setHighlightPrivacyPrompt] = useState(false);

  // Voice-First & Accessibility state
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [languageMode, setLanguageMode] =
    useState<TabletLanguageMode>("hinglish");
  const [largeText, setLargeText] = useState(false);
  const [micTarget, setMicTarget] = useState<MicTarget>(null);
  const [voiceStatusHint, setVoiceStatusHint] = useState<string | null>(null);

  // Shared question state for MedicineScanCard (allows voice mic in card to populate it)
  const [medQuestion, setMedQuestion] = useState(DEFAULT_MED_QUESTION);

  // Inline Privacy Rule Undo tracking
  const [unblockedRuleIds, setUnblockedRuleIds] = useState<Set<number>>(
    () => new Set()
  );
  const [undoBusyRuleId, setUndoBusyRuleId] = useState<number | null>(null);

  // Chat scroll & "Jump to latest" state
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);

  const voiceEnabledRef = useRef(voiceEnabled);
  const languageModeRef = useRef(languageMode);
  voiceEnabledRef.current = voiceEnabled;
  languageModeRef.current = languageMode;

  const { speakingId, speak: playbackSpeak, stop: playbackStop, unlock: playbackUnlock } =
    playback;
  const {
    phase: micPhase,
    micLevel,
    modelState,
    start: captureStart,
    stopAndTranscribe: captureStopAndTranscribe,
    cancel: captureCancel,
  } = capture;

  const checkIn = parentState?.check_in ?? null;

  const speakText = useCallback(
    async (rawText: string, itemId: string, force = false): Promise<void> => {
      if (!force && !voiceEnabledRef.current) return;
      await playbackSpeak(rawText, itemId, {
        language: languageModeRef.current,
        cleanMarkdown: true,
      });
    },
    [playbackSpeak]
  );

  const scrollToLatest = useCallback((behavior: ScrollBehavior = "smooth") => {
    const el = chatScrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
    isNearBottomRef.current = true;
    setShowJumpToLatest(false);
  }, []);

  const handleChatScroll = () => {
    const el = chatScrollRef.current;
    if (!el) return;
    const distanceFromBottom =
      el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom <= 72;
    isNearBottomRef.current = nearBottom;
    setShowJumpToLatest(!nearBottom);
  };

  useEffect(() => {
    if (isNearBottomRef.current) {
      scrollToLatest("smooth");
    } else if (messages.length > 1) {
      setShowJumpToLatest(true);
    }
  }, [messages.length, sending, scrollToLatest]);

  useEffect(() => {
    if (guidedStep1Nonce === 0) return;
    setInput(PRIVACY_DEMO_CHIP);
    setHighlightPrivacyPrompt(true);
  }, [guidedStep1Nonce]);

  useEffect(() => {
    if (resetEpoch === 0) return;
    captureCancel();
    playbackStop();
    setMicTarget(null);
    setMessages([createWelcomeMessage()]);
    setInput("");
    setHighlightPrivacyPrompt(false);
    setChatError(null);
    setVoiceStatusHint(null);
    setMedQuestion(DEFAULT_MED_QUESTION);
    setUnblockedRuleIds(new Set());
    setUndoBusyRuleId(null);
    setShowJumpToLatest(false);
    isNearBottomRef.current = true;
  }, [resetEpoch, captureCancel, playbackStop]);

  const sendMessage = useCallback(
    async (text: string, detectedLanguage?: "en" | "hi" | null) => {
      const trimmed = text.trim();
      if (!trimmed || sending) return;

      playbackUnlock();
      const userMsg: ChatMessage = {
        id: `u-${Date.now()}`,
        role: "user",
        content: trimmed,
        timestamp: new Date().toISOString(),
      };
      const historyPayload = messages.map((m) => ({
        role: m.role,
        content: m.content,
      }));

      isNearBottomRef.current = true;
      setMessages((prev) => [...prev, userMsg]);
      setInput("");
      setHighlightPrivacyPrompt(false);
      setSending(true);
      setChatError(null);

      try {
        const res = await guardioApi.sendParentTurn(
          trimmed,
          historyPayload,
          "tablet",
          {
            language_mode: languageModeRef.current,
            detected_language:
              detectedLanguage !== undefined
                ? detectedLanguage
                : /[\u0900-\u097F]/.test(trimmed)
                  ? "hi"
                  : null,
          }
        );
        const replyId = `a-${Date.now()}`;
        isNearBottomRef.current = true;
        setMessages((prev) => [
          ...prev,
          {
            id: replyId,
            role: "assistant",
            content: res.reply,
            timestamp: new Date().toISOString(),
            actions: res.actions,
          },
        ]);
        await onRefreshAll(true);
        if (voiceEnabledRef.current) {
          void speakText(res.reply, replyId);
        }
      } catch (err) {
        setChatError(
          err instanceof Error ? err.message : "Baat bhejne mein dikkat aayi."
        );
      } finally {
        setSending(false);
      }
    },
    [messages, onRefreshAll, playbackUnlock, sending, speakText]
  );

  const handleToggleMic = useCallback(
    async (target: Exclude<MicTarget, null>) => {
      if (micPhase === "transcribing") return;
      playbackUnlock();
      playbackStop();

      if (micPhase === "listening" && micTarget === target) {
        await captureStopAndTranscribe();
        return;
      }

      setMicTarget(target);
      setVoiceStatusHint(null);
      setChatError(null);

      await captureStart({
        language: languageModeRef.current,
        silenceHangoverMs: 850,
        onTranscribed: async (transcription) => {
          setMicTarget(null);
          if (target === "chat") {
            await sendMessage(
              transcription.text,
              transcription.detected_language
            );
          } else {
            setMedQuestion(transcription.text);
          }
        },
        onShortAudio: () => {
          setMicTarget(null);
          setVoiceStatusHint("Aawaz saaf nahi sunai di — phir se boliye.");
        },
        onEmptyTranscript: () => {
          setMicTarget(null);
          setVoiceStatusHint(
            "Kuch sunai nahi diya — dobara tap karke boliye."
          );
        },
        onNoSpeechTimeout: () => {
          setMicTarget(null);
          setVoiceStatusHint("Koi aawaz nahi aayi — jab chahein tab boliye.");
        },
        onError: (err) => {
          setMicTarget(null);
          setVoiceStatusHint(
            err.message || "Microphone permission allow karein."
          );
        },
      });
    },
    [
      captureStart,
      captureStopAndTranscribe,
      micPhase,
      micTarget,
      playbackStop,
      playbackUnlock,
      sendMessage,
    ]
  );

  const handleUndoPrivacyRule = useCallback(
    async (ruleId: number) => {
      setUndoBusyRuleId(ruleId);
      setChatError(null);
      try {
        await guardioApi.deletePrivacyRule(ruleId);
        setUnblockedRuleIds((prev) => {
          const next = new Set(prev);
          next.add(ruleId);
          return next;
        });
        await onRefreshAll(true);
      } catch (err) {
        setChatError(
          err instanceof Error
            ? err.message
            : "Privacy rule hatane mein dikkat aayi."
        );
      } finally {
        setUndoBusyRuleId(null);
      }
    },
    [onRefreshAll]
  );

  const handleConfirmOkay = async () => {
    await sendMessage(
      "Haan, main bilkul theek hoon. Chinta ki koi baat nahi hai."
    );
  };

  const bodyTextClass = largeText
    ? "text-xl leading-relaxed transition-[font-size,line-height] duration-200 ease-out"
    : "text-base leading-relaxed transition-[font-size,line-height] duration-200 ease-out";
  const visionTextClass = largeText
    ? "text-xl leading-relaxed transition-[font-size,line-height] duration-200 ease-out sm:text-2xl"
    : "text-lg leading-relaxed transition-[font-size,line-height] duration-200 ease-out";

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      {/* Amma's Tablet Header Bar with A / A+ Large Text Toggle */}
      <div className="guardio-card flex flex-wrap items-center justify-between gap-3 rounded-3xl px-5 py-4 sm:px-7">
        <div>
          <h1
            className={`font-display font-bold tracking-[-0.02em] text-[#1C1917] transition-[font-size] duration-200 ease-out ${
              largeText ? "text-2xl sm:text-3xl" : "text-xl sm:text-2xl"
            }`}
          >
            Amma&apos;s Tablet
          </h1>
          <p
            className={`font-medium text-[#6B655E] transition-[font-size] duration-200 ease-out ${
              largeText ? "text-sm" : "text-xs"
            }`}
          >
            Voice-First Saathi · Tap karke aaram se baat karein
          </p>
        </div>

        <button
          type="button"
          onClick={() => setLargeText((prev) => !prev)}
          aria-pressed={largeText}
          className={`inline-flex min-h-[48px] items-center gap-2 rounded-2xl border px-4 py-2 text-sm font-bold transition-all duration-150 focus-visible:ring-2 focus-visible:ring-[#1B4D3E] focus-visible:ring-offset-2 active:scale-[0.99] ${
            largeText
              ? "border-[#1B4D3E] bg-[#1B4D3E] text-white shadow-sm"
              : "border-[#E4DDD0] bg-[#FAF6EE] text-[#1C1917] hover:border-[#C5DDD1] hover:bg-[#EBF3EF]/60"
          }`}
          title="Toggle larger text size"
        >
          <span className="text-xs opacity-75">A</span>
          <span>/</span>
          <span className="text-base font-extrabold">A+</span>
          <span className="text-xs font-semibold">
            {largeText ? "Large ON" : "Large Text"}
          </span>
        </button>
      </div>

      {/* Proactive Check-In Banner when checking_parent */}
      {checkIn && (
        <section className="rounded-3xl border-2 border-amber-300/90 bg-[#FDF8F1] p-6 shadow-[0_1px_2px_rgba(28,25,23,0.03),0_8px_24px_-12px_rgba(217,119,6,0.16)] sm:p-8">
          <div className="flex flex-col items-start justify-between gap-6 md:flex-row md:items-center">
            <div className="space-y-2.5">
              <span className="inline-flex items-center gap-2 rounded-full border border-amber-200 bg-amber-100/80 px-3.5 py-1 text-sm font-bold text-amber-900">
                <HeartHandshake className="h-4 w-4" />
                Gentle Check-In
              </span>
              <h2 className="font-display text-2xl font-bold tracking-[-0.02em] text-[#1C1917] sm:text-3xl">
                Amma, kya aap theek hain?
              </h2>
              <p className={`max-w-xl text-[#57524B] ${visionTextClass}`}>
                {checkIn.check_in_prompt ||
                  "Watch par ek movement detect hui thi. Agar aap theek hain toh neeche tap karein."}
              </p>
            </div>

            <button
              type="button"
              disabled={sending}
              onClick={() => void handleConfirmOkay()}
              className="flex min-h-[64px] w-full shrink-0 items-center justify-center gap-3 rounded-2xl bg-[#1B4D3E] px-7 py-4 text-lg font-bold text-white shadow-md transition hover:bg-[#153E32] focus-visible:ring-2 focus-visible:ring-[#1B4D3E] focus-visible:ring-offset-2 active:scale-[0.985] disabled:opacity-60 md:w-auto"
            >
              <CheckCircle2 className="h-6 w-6 shrink-0" />
              Haan, Main Theek Hoon (I&apos;m Okay)
            </button>
          </div>
        </section>
      )}

      {/* Main Two-Column Senior Layout */}
      <div className="grid grid-cols-1 gap-7 lg:grid-cols-12 lg:gap-8">
        {/* Voice-First Hinglish Companion Chat */}
        <section className="guardio-card relative flex flex-col rounded-3xl border-t-4 border-t-[#1B4D3E] p-5 sm:p-7 lg:col-span-7">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[#EFEAE0] pb-4">
            <div className="flex items-center gap-3.5">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-[#C5DDD1] bg-[#EBF3EF] text-[#1B4D3E] shadow-sm">
                <MessageCircleHeart className="h-6 w-6" />
              </div>
              <div>
                <h2 className="font-display text-xl font-bold tracking-[-0.015em] text-[#1C1917]">
                  Guardio Saathi
                </h2>
                <p className="text-sm text-[#6B655E]">
                  Hinglish Chat · Boliye ya likhiye, main yaad rakhunga
                </p>
              </div>
            </div>

            {/* Header Voice Controls: Aawaz ON/OFF + Language Pills */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setVoiceEnabled((prev) => {
                    const next = !prev;
                    voiceEnabledRef.current = next;
                    if (!next) {
                      playbackStop();
                    } else {
                      playbackUnlock();
                    }
                    return next;
                  });
                }}
                className={`inline-flex min-h-[48px] items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-bold transition focus-visible:ring-2 focus-visible:ring-[#1B4D3E] focus-visible:ring-offset-2 active:scale-[0.985] ${
                  voiceEnabled
                    ? "border-[#C5DDD1] bg-[#EBF3EF] text-[#1B4D3E]"
                    : "border-[#E5E0D8] bg-[#F2EFE9] text-[#57524B]"
                }`}
              >
                {voiceEnabled ? (
                  <Volume2 className="h-4 w-4" />
                ) : (
                  <VolumeX className="h-4 w-4" />
                )}
                {voiceEnabled ? "Aawaz ON" : "Aawaz OFF"}
              </button>

              <div
                role="group"
                aria-label="Language mode"
                className="guardio-well inline-flex rounded-full p-1"
              >
                {(
                  [
                    { id: "auto", label: "Auto" },
                    { id: "hinglish", label: "Hinglish" },
                    { id: "hindi", label: "Hindi" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setLanguageMode(opt.id)}
                    className={`min-h-[40px] rounded-full px-3 py-1 text-xs font-bold transition focus-visible:ring-2 focus-visible:ring-[#1B4D3E] ${
                      languageMode === opt.id
                        ? "bg-[#1C1917] text-white shadow-sm"
                        : "text-[#6B655E] hover:text-[#1C1917]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Voice STT status banner (only shown while initializing/error) */}
          {(modelState.status === "loading" || modelState.status === "error") && (
            <div className="mb-3 rounded-2xl border border-sky-200 bg-sky-50 px-3.5 py-2 text-xs font-medium text-sky-900">
              <div className="flex items-center justify-between">
                <span>
                  {modelState.status === "error"
                    ? `Voice transcription error: ${modelState.error ?? "failed"}`
                    : "Gemini voice transcription ready ho raha hai..."}
                </span>
                <span className="font-bold tabular-nums">
                  {modelState.progress}%
                </span>
              </div>
            </div>
          )}

          {/* Scrollable Chat Feed with aria-live + Floating Jump to Latest */}
          <div className="relative mb-4 flex-1">
            <div
              ref={chatScrollRef}
              onScroll={handleChatScroll}
              aria-live="polite"
              aria-relevant="additions"
              className="max-h-[410px] min-h-[290px] space-y-4 overflow-y-auto rounded-2xl border border-[#E4DDD0] bg-[#F5F2EB]/75 p-4 sm:p-5"
            >
              {messages.map((msg) => {
                const isUser = msg.role === "user";
                const visibleActions = (msg.actions ?? []).filter(
                  (act) => !act.ignored
                );
                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${
                      isUser ? "items-end" : "items-start"
                    }`}
                  >
                    {/* Speaker Header + Avatar + Timestamp */}
                    <div
                      className={`mb-1.5 flex items-center gap-2 ${
                        isUser ? "flex-row-reverse" : "flex-row"
                      }`}
                    >
                      <span
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border shadow-sm ${
                          isUser
                            ? "border-stone-700 bg-[#1C1917] text-white"
                            : "border-[#C5DDD1] bg-[#EBF3EF] text-[#1B4D3E]"
                        }`}
                        aria-hidden="true"
                      >
                        {isUser ? (
                          <User className="h-3.5 w-3.5" />
                        ) : (
                          <ShieldCheck className="h-4 w-4" />
                        )}
                      </span>
                      <span className="text-xs font-bold text-[#1C1917]">
                        {isUser ? "Amma" : "Guardio"}
                      </span>
                      <span className="font-mono text-[11px] tabular-nums text-[#6B655E]">
                        {formatBubbleTime(msg.timestamp)}
                      </span>
                    </div>

                    {/* Message Bubble */}
                    <div
                      className={`max-w-[92%] rounded-2xl px-4 py-3 tabular-nums shadow-sm ${bodyTextClass} ${
                        isUser
                          ? "rounded-tr-sm bg-[#1C1917] text-white"
                          : "rounded-tl-sm border border-[#E4DDD0] bg-[#FFFDF9] text-[#1C1917]"
                      }`}
                    >
                      {isUser
                        ? msg.content
                        : renderFormattedText(msg.content)}

                      {!isUser && (
                        <div className="mt-3 flex items-center justify-end">
                          <button
                            type="button"
                            onClick={() => {
                              if (speakingId === msg.id) {
                                playbackStop();
                              } else {
                                void speakText(msg.content, msg.id, true);
                              }
                            }}
                            className={`inline-flex min-h-[48px] items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold transition focus-visible:ring-2 focus-visible:ring-[#1B4D3E] focus-visible:ring-offset-2 active:scale-[0.985] ${
                              speakingId === msg.id
                                ? "border-[#1B4D3E] bg-[#1B4D3E] text-white shadow-sm ring-2 ring-[#C5DDD1]"
                                : "border-[#E5E0D8] bg-[#FAF8F4] text-[#1C1917] hover:border-[#C5DDD1] hover:bg-[#EBF3EF]/70"
                            }`}
                          >
                            {speakingId === msg.id ? (
                              <>
                                <Square className="h-3.5 w-3.5 fill-current" />
                                Stop
                              </>
                            ) : (
                              <>
                                <Volume2 className="h-4 w-4" />
                                Suniye
                              </>
                            )}
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Rich Inline Action Cards */}
                    {visibleActions.length > 0 && (
                      <div className="mt-2.5 flex w-full max-w-[92%] flex-col gap-2">
                        {visibleActions.map((act, idx) => (
                          <InlineActionCard
                            key={`${msg.id}-act-${idx}`}
                            action={act}
                            unblockedRuleIds={unblockedRuleIds}
                            undoBusyRuleId={undoBusyRuleId}
                            onUndoPrivacyRule={(ruleId) =>
                              void handleUndoPrivacyRule(ruleId)
                            }
                          />
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}

              {sending && (
                <div className="inline-flex items-center gap-2 rounded-2xl border border-[#E5E0D8] bg-[#FFFDF9] px-4 py-3 text-sm font-medium text-[#6B655E] shadow-sm">
                  <Loader2 className="h-4 w-4 animate-spin text-[#1B4D3E]" />
                  Guardio soch raha hai...
                </div>
              )}
            </div>

            {/* Floating Jump to Latest Pill */}
            {showJumpToLatest && (
              <button
                type="button"
                onClick={() => scrollToLatest("smooth")}
                className="absolute bottom-3 left-1/2 inline-flex min-h-[48px] -translate-x-1/2 items-center gap-1.5 rounded-full border border-[#1B4D3E]/25 bg-[#1B4D3E] px-4 py-2 text-xs font-bold text-white shadow-lg transition hover:bg-[#153E32] focus-visible:ring-2 focus-visible:ring-[#1B4D3E] focus-visible:ring-offset-2 active:scale-[0.98]"
              >
                <ArrowDown className="h-4 w-4" />
                Jump to latest
              </button>
            )}
          </div>

          {/* One-Tap Demo Chips */}
          <div className="mb-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#6B655E]">
                Ek Tap Mein Kahein
              </div>
              {highlightPrivacyPrompt && (
                <span className="inline-flex items-center gap-1 rounded-full border border-[#C5DDD1] bg-[#EBF3EF] px-2.5 py-0.5 text-[11px] font-bold text-[#1B4D3E]">
                  Step 1 · Tap privacy boundary below
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {DEMO_CHIPS.map((chip) => {
                const isGuidedTarget =
                  highlightPrivacyPrompt && chip === PRIVACY_DEMO_CHIP;
                return (
                  <button
                    key={chip}
                    type="button"
                    disabled={sending}
                    onClick={() => {
                      playbackUnlock();
                      void sendMessage(chip);
                    }}
                    className={`min-h-[48px] rounded-2xl border px-4 py-2.5 text-left font-semibold transition-all duration-150 focus-visible:ring-2 focus-visible:ring-[#1B4D3E] focus-visible:ring-offset-2 active:scale-[0.99] disabled:opacity-60 ${
                      isGuidedTarget
                        ? "border-[#1B4D3E] bg-[#EBF3EF] text-[#1B4D3E] shadow-sm ring-2 ring-[#1B4D3E]/25"
                        : "border-[#E4DDD0] bg-[#FAF6EE] text-[#1C1917] hover:border-[#C5DDD1] hover:bg-[#EBF3EF]/60"
                    } ${largeText ? "text-base" : "text-sm"}`}
                  >
                    &ldquo;{chip}&rdquo;
                  </button>
                );
              })}
            </div>
          </div>

          {/* Sticky Bottom Voice Composer Dock */}
          <div className="sticky bottom-0 -mx-5 -mb-5 rounded-b-3xl border-t border-[#E4DDD0] bg-[#FFFDF9]/95 px-5 pb-5 pt-3.5 backdrop-blur-md sm:-mx-7 sm:-mb-7 sm:px-7 sm:pb-6">
            {(chatError || voiceStatusHint) && (
              <p className="mb-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-sm font-medium text-red-700">
                {chatError ?? voiceStatusHint}
              </p>
            )}

            {/* Primary 60px Voice CTA with Animated Live Audio Bars */}
            <button
              type="button"
              disabled={
                sending ||
                micPhase === "transcribing" ||
                (micPhase === "listening" && micTarget !== "chat")
              }
              onClick={() => void handleToggleMic("chat")}
              className={`mb-3 flex min-h-[60px] w-full items-center justify-center gap-3 rounded-2xl px-6 py-3.5 text-lg font-bold transition-all duration-150 focus-visible:ring-2 focus-visible:ring-[#1B4D3E] focus-visible:ring-offset-2 active:scale-[0.99] disabled:opacity-60 ${
                micPhase === "listening" && micTarget === "chat"
                  ? "animate-mic-pulse bg-red-600 text-white shadow-[0_4px_0_0_rgba(153,27,27,0.9)] ring-2 ring-red-400/60 hover:bg-red-700"
                  : micPhase === "transcribing" && micTarget === "chat"
                    ? "bg-[#1C1917] text-white shadow-sm"
                    : "bg-[#1B4D3E] text-white shadow-[0_4px_0_0_rgba(17,50,40,0.9)] hover:bg-[#153E32]"
              }`}
            >
              {micPhase === "transcribing" && micTarget === "chat" ? (
                <>
                  <Loader2 className="h-5 w-5 animate-spin" />
                  <span>Samajh rahi hoon...</span>
                </>
              ) : micPhase === "listening" && micTarget === "chat" ? (
                <>
                  <Square className="h-5 w-5 shrink-0 fill-current" />
                  <span>Sun rahi hoon... (Tap to Send)</span>
                  <span
                    aria-hidden="true"
                    className="ml-1 inline-flex h-6 items-center gap-1"
                  >
                    {AUDIO_BAR_WEIGHTS.map((weight, idx) => {
                      const heightPct = Math.max(
                        24,
                        Math.min(100, Math.round(micLevel * 100 * weight + 18))
                      );
                      return (
                        <span
                          key={idx}
                          className="w-1.5 rounded-full bg-white transition-all duration-75"
                          style={{ height: `${heightPct}%` }}
                        />
                      );
                    })}
                  </span>
                </>
              ) : (
                <>
                  <Mic className="h-5 w-5" />
                  <span>Boliye (Tap to Talk)</span>
                </>
              )}
            </button>

            {/* Compact Fallback Text Input */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void sendMessage(input);
              }}
              className="flex flex-col gap-2.5 sm:flex-row"
            >
              <input
                type="text"
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  if (highlightPrivacyPrompt) setHighlightPrivacyPrompt(false);
                }}
                placeholder="Ya yahan apni baat likhein..."
                className={`min-h-[48px] flex-1 rounded-2xl border px-4 text-[#1C1917] placeholder:text-[#8A837A] transition-[font-size,border-color,background-color] duration-200 focus:border-[#1B4D3E] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1B4D3E]/20 ${
                  highlightPrivacyPrompt
                    ? "border-[#1B4D3E] bg-[#EBF3EF]/50 ring-2 ring-[#1B4D3E]/20"
                    : "border-[#E4DDD0] bg-[#FAF6EE]"
                } ${largeText ? "text-lg" : "text-sm"}`}
              />
              <button
                type="submit"
                disabled={sending || !input.trim()}
                className={`inline-flex min-h-[48px] items-center justify-center gap-2 rounded-2xl px-5 text-sm font-bold text-white shadow-sm transition focus-visible:ring-2 focus-visible:ring-[#1B4D3E] focus-visible:ring-offset-2 active:scale-[0.99] disabled:opacity-50 ${
                  highlightPrivacyPrompt
                    ? "bg-[#1B4D3E] ring-2 ring-[#1B4D3E]/30 hover:bg-[#153E32]"
                    : "bg-[#1C1917] hover:bg-stone-800"
                }`}
              >
                <Send className="h-4 w-4" />
                Bhejein
              </button>
            </form>
          </div>
        </section>

        {/* Extracted Medicine Strip Vision Helper */}
        <MedicineScanCard
          largeText={largeText}
          question={medQuestion}
          onChangeQuestion={setMedQuestion}
          speakingId={speakingId}
          voiceEnabled={voiceEnabled}
          onSpeak={speakText}
          onStopSpeaking={playbackStop}
          onUnlockAudio={playbackUnlock}
          onRefreshAll={onRefreshAll}
          micTarget={micTarget}
          micPhase={micPhase}
          onToggleVisionMic={() => void handleToggleMic("vision")}
          resetEpoch={resetEpoch}
        />
      </div>

      {/* Extracted Bottom Row: Meri Reminders & Privacy Receipts */}
      <ParentStatusCards
        parentState={parentState}
        largeText={largeText}
        speakingId={speakingId}
        onSpeak={speakText}
        onStopSpeaking={playbackStop}
        onUnlockAudio={playbackUnlock}
        onRefreshAll={onRefreshAll}
      />
    </div>
  );
}
