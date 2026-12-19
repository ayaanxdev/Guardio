import { useCallback, useEffect, useRef, useState } from "react";
import {
  Bell,
  Camera,
  CheckCircle2,
  HeartHandshake,
  Loader2,
  Lock,
  MessageCircleHeart,
  Mic,
  Pill,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Upload,
  Volume2,
  VolumeX,
} from "lucide-react";
import { guardioApi } from "../api";
import { startMicCapture, type ActiveMicSession } from "../audio/micRecorder";
import {
  whisperClient,
  type WhisperModelState,
} from "../audio/whisperClient";
import type { ParentStateResponse, ParentToolAction } from "../types";
import { renderFormattedText } from "../utils/formatText";

interface AmmaTabletViewProps {
  parentState: ParentStateResponse | null;
  onRefreshAll: (withContext?: boolean) => Promise<void>;
  resetEpoch?: number;
  guidedStep1Nonce?: number;
}

type TabletLanguageMode = "auto" | "hinglish" | "hindi";
type MicTarget = "chat" | "vision" | null;
type MicPhase = "idle" | "listening" | "transcribing";

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  actions?: ParentToolAction[];
}

const PRIVACY_DEMO_CHIP = "Priya ko meri health ke baare mein mat batana";

const DEMO_CHIPS = [
  "Subah 8 baje BP tablet remind kar dena",
  PRIVACY_DEMO_CHIP,
  "Aaj thodi thakaan lag rahi hai",
];

const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

function formatActionLabel(action: ParentToolAction): string {
  switch (action.tool) {
    case "create_reminder":
      return `Reminder Set: ${action.text ?? "Saved"}`;
    case "log_health_note":
      return `Note Logged (${action.category ?? "health"})`;
    case "set_privacy_rule":
      return `Privacy Rule: Blocked ${action.blocked_person ?? ""} (${action.topic ?? ""})`;
    case "confirm_wellbeing":
      return "Wellbeing Confirmed · Family Alert Cleared";
    case "trigger_family_escalation":
      return "Family Escalated · Rahul Notified";
    default:
      return action.tool;
  }
}

function cleanMarkdownForSpeech(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`#~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const DEFAULT_MED_QUESTION = "Yeh goli kab leni hai?";

const WELCOME_MESSAGE: ChatMessage = {
  id: "welcome",
  role: "assistant",
  content:
    "Namaste Amma! Main Guardio hoon. Aap mujhse apni dawai, yaad dilane wali baatein, ya apni privacy ke baare mein aaram se baat kar sakti hain.",
};

async function compressImageForUpload(
  file: File,
  maxDim = 1024,
  quality = 0.8
): Promise<File> {
  if (typeof document === "undefined" || !file.type.startsWith("image/")) {
    return file;
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Image decode failed"));
      el.src = objectUrl;
    });

    const { naturalWidth, naturalHeight } = img;
    if (!naturalWidth || !naturalHeight) return file;

    const scale = Math.min(1, maxDim / Math.max(naturalWidth, naturalHeight));
    const targetW = Math.max(1, Math.round(naturalWidth * scale));
    const targetH = Math.max(1, Math.round(naturalHeight * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;

    ctx.drawImage(img, 0, 0, targetW, targetH);
    const compressedBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", quality)
    );
    if (!compressedBlob) return file;

    const baseName = file.name.replace(/\.[^.]+$/, "") || "medicine";
    return new File([compressedBlob], `${baseName}.jpg`, {
      type: "image/jpeg",
    });
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function AmmaTabletView({
  parentState,
  onRefreshAll,
  resetEpoch = 0,
  guidedStep1Nonce = 0,
}: AmmaTabletViewProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([WELCOME_MESSAGE]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [highlightPrivacyPrompt, setHighlightPrivacyPrompt] = useState(false);

  // Voice-First & Accessibility state
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [languageMode, setLanguageMode] =
    useState<TabletLanguageMode>("hinglish");
  const [largeText, setLargeText] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [micTarget, setMicTarget] = useState<MicTarget>(null);
  const [micPhase, setMicPhase] = useState<MicPhase>("idle");
  const [micLevel, setMicLevel] = useState(0);
  const [voiceStatusHint, setVoiceStatusHint] = useState<string | null>(null);
  const [modelState, setModelState] = useState<WhisperModelState>(() =>
    whisperClient.getState()
  );

  // Medicine Vision Scanner state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [medQuestion, setMedQuestion] = useState(DEFAULT_MED_QUESTION);
  const [scanning, setScanning] = useState(false);
  const [scanAnswer, setScanAnswer] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);

  // Persistent Audio & Mic Refs
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUnlockedRef = useRef(false);
  const activeObjectUrlRef = useRef<string | null>(null);
  const activeSpeakAbortRef = useRef<AbortController | null>(null);
  const speakSessionRef = useRef(0);
  const micSessionRef = useRef<ActiveMicSession | null>(null);
  const micRunIdRef = useRef(0);
  const voiceEnabledRef = useRef(voiceEnabled);
  const languageModeRef = useRef(languageMode);

  voiceEnabledRef.current = voiceEnabled;
  languageModeRef.current = languageMode;

  const checkIn = parentState?.check_in ?? null;

  useEffect(() => {
    return whisperClient.subscribe(setModelState);
  }, []);

  const getAudioElement = useCallback((): HTMLAudioElement | null => {
    if (typeof window === "undefined") return null;
    if (!audioRef.current) {
      const audio = new Audio();
      audio.preload = "auto";
      audioRef.current = audio;
    }
    return audioRef.current;
  }, []);

  const revokeActiveAudioUrl = useCallback(() => {
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }
  }, []);

  const unlockAudioElement = useCallback(() => {
    if (typeof window === "undefined" || audioUnlockedRef.current) return;
    const audio = getAudioElement();
    if (!audio) return;
    try {
      audio.muted = true;
      audio.src = SILENT_WAV_DATA_URI;
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.then === "function") {
        void playPromise
          .then(() => {
            audioUnlockedRef.current = true;
            if (
              !activeObjectUrlRef.current &&
              audio.src.startsWith("data:audio/wav")
            ) {
              audio.pause();
              audio.removeAttribute("src");
            }
            audio.muted = false;
          })
          .catch(() => {
            audio.muted = false;
          });
      } else {
        audioUnlockedRef.current = true;
        audio.muted = false;
      }
    } catch {
      audio.muted = false;
    }
  }, [getAudioElement]);

  const stopSpeaking = useCallback(() => {
    speakSessionRef.current += 1;
    if (activeSpeakAbortRef.current) {
      activeSpeakAbortRef.current.abort();
      activeSpeakAbortRef.current = null;
    }
    const audio = audioRef.current;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      try {
        audio.currentTime = 0;
      } catch {
        // ignore if no media loaded
      }
      audio.removeAttribute("src");
      audio.load();
    }
    revokeActiveAudioUrl();
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setSpeakingId(null);
  }, [revokeActiveAudioUrl]);

  const speakWithBrowserFallback = useCallback(
    (cleanText: string, sessionId: number, itemId: string) => {
      if (
        speakSessionRef.current !== sessionId ||
        typeof window === "undefined" ||
        !("speechSynthesis" in window)
      ) {
        if (speakSessionRef.current === sessionId) {
          setSpeakingId(null);
        }
        return;
      }

      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(cleanText);
      const hasDevanagari = /[\u0900-\u097F]/.test(cleanText);
      utterance.lang =
        languageModeRef.current === "hindi" ||
        languageModeRef.current === "hinglish" ||
        hasDevanagari
          ? "hi-IN"
          : "en-IN";
      utterance.rate = 0.94;
      utterance.onend = () => {
        if (speakSessionRef.current === sessionId) {
          setSpeakingId(null);
        }
      };
      utterance.onerror = () => {
        if (speakSessionRef.current === sessionId) {
          setSpeakingId(null);
        }
      };
      setSpeakingId(itemId);
      window.speechSynthesis.speak(utterance);
    },
    []
  );

  const speakText = useCallback(
    async (rawText: string, itemId: string, force = false): Promise<void> => {
      const clean = cleanMarkdownForSpeech(rawText);
      if (!clean) return;
      if (!force && !voiceEnabledRef.current) return;

      stopSpeaking();
      unlockAudioElement();
      const sessionId = speakSessionRef.current;
      const audio = getAudioElement();
      if (!audio) {
        speakWithBrowserFallback(clean, sessionId, itemId);
        return;
      }

      const abortController = new AbortController();
      activeSpeakAbortRef.current = abortController;
      setSpeakingId(itemId);

      const ttsLangHint: "auto" | "hi" =
        languageModeRef.current === "hindi" || /[\u0900-\u097F]/.test(clean)
          ? "hi"
          : "auto";

      let mp3Blob: Blob;
      try {
        mp3Blob = await guardioApi.speakVoice(
          clean,
          ttsLangHint,
          abortController.signal
        );
      } catch (err) {
        if (activeSpeakAbortRef.current === abortController) {
          activeSpeakAbortRef.current = null;
        }
        if (
          abortController.signal.aborted ||
          (err instanceof DOMException && err.name === "AbortError") ||
          speakSessionRef.current !== sessionId
        ) {
          if (speakSessionRef.current === sessionId) {
            setSpeakingId(null);
          }
          return;
        }
        speakWithBrowserFallback(clean, sessionId, itemId);
        return;
      }

      if (activeSpeakAbortRef.current === abortController) {
        activeSpeakAbortRef.current = null;
      }
      if (speakSessionRef.current !== sessionId) {
        return;
      }

      const objectUrl = URL.createObjectURL(mp3Blob);
      revokeActiveAudioUrl();
      activeObjectUrlRef.current = objectUrl;

      audio.onended = () => {
        if (activeObjectUrlRef.current === objectUrl) {
          revokeActiveAudioUrl();
        }
        if (speakSessionRef.current === sessionId) {
          setSpeakingId(null);
        }
      };
      audio.onerror = () => {
        if (activeObjectUrlRef.current === objectUrl) {
          revokeActiveAudioUrl();
        }
        if (speakSessionRef.current === sessionId) {
          speakWithBrowserFallback(clean, sessionId, itemId);
        }
      };
      audio.muted = false;
      audio.volume = 1;
      audio.src = objectUrl;
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === "function") {
        void playPromise.catch(() => {
          if (speakSessionRef.current === sessionId) {
            speakWithBrowserFallback(clean, sessionId, itemId);
          }
        });
      }
    },
    [
      getAudioElement,
      revokeActiveAudioUrl,
      speakWithBrowserFallback,
      stopSpeaking,
      unlockAudioElement,
    ]
  );

  const cancelMicSession = useCallback(() => {
    micRunIdRef.current += 1;
    if (micSessionRef.current) {
      micSessionRef.current.cancel();
      micSessionRef.current = null;
    }
    setMicLevel(0);
    setMicPhase("idle");
    setMicTarget(null);
  }, []);

  useEffect(() => {
    return () => {
      cancelMicSession();
      stopSpeaking();
    };
  }, [cancelMicSession, stopSpeaking]);

  useEffect(() => {
    if (guidedStep1Nonce === 0) return;
    setInput(PRIVACY_DEMO_CHIP);
    setHighlightPrivacyPrompt(true);
  }, [guidedStep1Nonce]);

  useEffect(() => {
    if (resetEpoch === 0) return;
    cancelMicSession();
    stopSpeaking();
    setMessages([WELCOME_MESSAGE]);
    setInput("");
    setHighlightPrivacyPrompt(false);
    setChatError(null);
    setVoiceStatusHint(null);
    setSelectedFile(null);
    setPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
    setMedQuestion(DEFAULT_MED_QUESTION);
    setScanAnswer(null);
    setScanError(null);
  }, [resetEpoch, cancelMicSession, stopSpeaking]);

  const sendMessage = useCallback(
    async (text: string, detectedLanguage?: "en" | "hi" | null) => {
      const trimmed = text.trim();
      if (!trimmed || sending) return;

      unlockAudioElement();
      const userMsg: ChatMessage = {
        id: `u-${Date.now()}`,
        role: "user",
        content: trimmed,
      };
      const historyPayload = messages.map((m) => ({
        role: m.role,
        content: m.content,
      }));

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
        setMessages((prev) => [
          ...prev,
          {
            id: replyId,
            role: "assistant",
            content: res.reply,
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
    [messages, onRefreshAll, sending, speakText, unlockAudioElement]
  );

  const handleCapturedAudio = useCallback(
    async (
      audio: Float32Array,
      target: Exclude<MicTarget, null>,
      runId: number
    ) => {
      if (micRunIdRef.current !== runId) return;

      if (audio.length < 1600) {
        setMicPhase("idle");
        setMicTarget(null);
        setVoiceStatusHint("Aawaz saaf nahi sunai di — phir se boliye.");
        return;
      }

      setMicPhase("transcribing");
      setVoiceStatusHint(null);

      try {
        const transcription = await whisperClient.transcribe(
          audio,
          languageModeRef.current
        );
        if (micRunIdRef.current !== runId) return;

        const transcript = transcription.text.trim();
        setMicPhase("idle");
        setMicTarget(null);

        if (!transcript) {
          setVoiceStatusHint("Kuch sunai nahi diya — dobara tap karke boliye.");
          return;
        }

        if (target === "chat") {
          await sendMessage(transcript, transcription.detected_language);
        } else {
          setMedQuestion(transcript);
        }
      } catch (err) {
        if (micRunIdRef.current !== runId) return;
        setMicPhase("idle");
        setMicTarget(null);
        setVoiceStatusHint(
          err instanceof Error ? err.message : "Voice samajhne mein dikkat aayi."
        );
      }
    },
    [sendMessage]
  );

  const handleToggleMic = useCallback(
    async (target: Exclude<MicTarget, null>) => {
      if (micPhase === "transcribing") return;
      unlockAudioElement();
      stopSpeaking();

      // Second tap on active mic immediately stops recording and transcribes.
      if (micPhase === "listening" && micTarget === target && micSessionRef.current) {
        const activeSession = micSessionRef.current;
        const runId = micRunIdRef.current;
        micSessionRef.current = null;
        setMicLevel(0);
        const result = await activeSession.stop();
        await handleCapturedAudio(result.audio, target, runId);
        return;
      }

      cancelMicSession();
      const runId = micRunIdRef.current;
      setMicTarget(target);
      setMicPhase("listening");
      setVoiceStatusHint(null);
      setChatError(null);

      // Keep STT client state ready while listening (server-side Gemini STT).
      void whisperClient.ensureLoaded().catch(() => {
        // surfaced cleanly via modelState
      });

      try {
        const session = await startMicCapture({
          silenceHangoverMs: 850,
          onLevel: (level) => {
            if (micRunIdRef.current === runId) {
              setMicLevel(level);
            }
          },
          onAutoSilence: (result) => {
            if (micSessionRef.current === session) {
              micSessionRef.current = null;
            }
            if (micRunIdRef.current === runId) {
              void handleCapturedAudio(result.audio, target, runId);
            }
          },
          onNoSpeechTimeout: () => {
            if (micSessionRef.current === session) {
              micSessionRef.current = null;
            }
            if (micRunIdRef.current !== runId) return;
            setMicPhase("idle");
            setMicTarget(null);
            setMicLevel(0);
            setVoiceStatusHint("Koi aawaz nahi aayi — jab chahein tab boliye.");
          },
          onError: (err) => {
            if (micSessionRef.current === session) {
              micSessionRef.current = null;
            }
            if (micRunIdRef.current !== runId) return;
            setMicPhase("idle");
            setMicTarget(null);
            setMicLevel(0);
            setVoiceStatusHint(err.message);
          },
        });

        if (micRunIdRef.current !== runId) {
          session.cancel();
          return;
        }
        micSessionRef.current = session;
      } catch (err) {
        if (micRunIdRef.current !== runId) return;
        setMicPhase("idle");
        setMicTarget(null);
        setVoiceStatusHint(
          err instanceof Error
            ? err.message
            : "Microphone permission allow karein."
        );
      }
    },
    [
      cancelMicSession,
      handleCapturedAudio,
      micPhase,
      micTarget,
      stopSpeaking,
      unlockAudioElement,
    ]
  );

  const handleConfirmOkay = async () => {
    await sendMessage("Haan, main bilkul theek hoon. Chinta ki koi baat nahi hai.");
  };

  const handleFileChange = (file: File | null) => {
    if (!file) return;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setSelectedFile(file);
    setPreviewUrl(URL.createObjectURL(file));
    setScanAnswer(null);
    setScanError(null);
  };

  const handleScanMedicine = async () => {
    if (!selectedFile || scanning) return;
    unlockAudioElement();
    setScanning(true);
    setScanError(null);
    try {
      const optimizedFile = await compressImageForUpload(selectedFile, 1024, 0.8);
      const res = await guardioApi.scanMedicineStrip(
        optimizedFile,
        medQuestion.trim() || DEFAULT_MED_QUESTION,
        true
      );
      setScanAnswer(res.answer);
      await onRefreshAll(true);
      if (voiceEnabledRef.current) {
        void speakText(res.answer, "vision");
      }
    } catch (err) {
      setScanError(
        err instanceof Error
          ? err.message
          : "Dawai ki photo padhne mein dikkat aayi."
      );
    } finally {
      setScanning(false);
    }
  };

  const handleReadReminders = () => {
    unlockAudioElement();
    if (speakingId === "reminders") {
      stopSpeaking();
      return;
    }
    const reminders = parentState?.reminders ?? [];
    if (reminders.length === 0) {
      void speakText("Amma, abhi aapka koi pending reminder nahi hai.", "reminders", true);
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
    void speakText(speech, "reminders", true);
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
          className={`inline-flex min-h-[48px] items-center gap-2 rounded-2xl border px-4 py-2 text-sm font-bold transition-all duration-150 active:scale-[0.99] ${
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
              onClick={handleConfirmOkay}
              className="flex min-h-[64px] w-full shrink-0 items-center justify-center gap-3 rounded-2xl bg-[#1B4D3E] px-7 py-4 text-lg font-bold text-white shadow-md transition hover:bg-[#153E32] active:scale-[0.985] disabled:opacity-60 md:w-auto"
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
        <section className="guardio-card flex flex-col rounded-3xl border-t-4 border-t-[#1B4D3E] p-6 lg:col-span-7 sm:p-8">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-[#EFEAE0] pb-4">
            <div className="flex items-center gap-3.5">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[#C5DDD1] bg-[#EBF3EF] text-[#1B4D3E] shadow-sm">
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
                      stopSpeaking();
                    } else {
                      unlockAudioElement();
                    }
                    return next;
                  });
                }}
                className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold transition active:scale-[0.985] ${
                  voiceEnabled
                    ? "border-[#C5DDD1] bg-[#EBF3EF] text-[#1B4D3E]"
                    : "border-[#E5E0D8] bg-[#F2EFE9] text-[#57524B]"
                }`}
              >
                {voiceEnabled ? (
                  <Volume2 className="h-3.5 w-3.5" />
                ) : (
                  <VolumeX className="h-3.5 w-3.5" />
                )}
                {voiceEnabled ? "Aawaz ON" : "Aawaz OFF"}
              </button>

              <div
                role="group"
                aria-label="Language mode"
                className="guardio-well inline-flex rounded-full p-0.5"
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
                    className={`rounded-full px-2.5 py-1 text-xs font-bold transition ${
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
                <span className="tabular-nums font-bold">
                  {modelState.progress}%
                </span>
              </div>
            </div>
          )}

          {/* Chat Feed */}
          <div className="mb-5 max-h-[340px] flex-1 space-y-3.5 overflow-y-auto rounded-2xl border border-[#E4DDD0] bg-[#F5F2EB]/75 p-4 sm:p-5">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col ${
                  msg.role === "user" ? "items-end" : "items-start"
                }`}
              >
                <div
                  className={`max-w-[90%] rounded-2xl px-4 py-3 tabular-nums shadow-sm ${bodyTextClass} ${
                    msg.role === "user"
                      ? "bg-[#1C1917] text-white"
                      : "border border-[#E4DDD0] bg-[#FFFDF9] text-[#1C1917]"
                  }`}
                >
                  {msg.role === "assistant"
                    ? renderFormattedText(msg.content)
                    : msg.content}

                  {msg.role === "assistant" && (
                    <div className="mt-3 flex items-center justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          if (speakingId === msg.id) {
                            stopSpeaking();
                          } else {
                            void speakText(msg.content, msg.id, true);
                          }
                        }}
                        className={`inline-flex min-h-[48px] items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold transition active:scale-[0.985] ${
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

                {msg.actions && msg.actions.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {msg.actions.map((act, idx) => (
                      <span
                        key={`${msg.id}-act-${idx}`}
                        className="inline-flex items-center gap-1.5 rounded-full border border-[#C5DDD1] bg-[#EBF3EF] px-3 py-1 text-xs font-semibold tabular-nums text-[#1B4D3E]"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        {formatActionLabel(act)}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {sending && (
              <div className="inline-flex items-center gap-2 rounded-2xl border border-[#E5E0D8] bg-white px-4 py-2.5 text-sm text-[#6B655E]">
                Guardio soch raha hai...
              </div>
            )}
          </div>

          {/* One-Tap Demo Chips */}
          <div className="mb-5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#6B655E]">
                Ek Tap Mein Kahein
              </div>
              {highlightPrivacyPrompt && (
                <span className="inline-flex items-center gap-1 rounded-full border border-[#C5DDD1] bg-[#EBF3EF] px-2.5 py-0.5 text-[11px] font-bold text-[#1B4D3E]">
                  Step 1 · Tap privacy boundary below
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-2.5">
              {DEMO_CHIPS.map((chip) => {
                const isGuidedTarget =
                  highlightPrivacyPrompt && chip === PRIVACY_DEMO_CHIP;
                return (
                  <button
                    key={chip}
                    type="button"
                    disabled={sending}
                    onClick={() => {
                      unlockAudioElement();
                      void sendMessage(chip);
                    }}
                    className={`min-h-[48px] rounded-2xl border px-4 py-2.5 text-left font-semibold transition-all duration-150 active:scale-[0.99] disabled:opacity-60 ${
                      isGuidedTarget
                        ? "border-[#1B4D3E] bg-[#EBF3EF] text-[#1B4D3E] ring-2 ring-[#1B4D3E]/25 shadow-sm"
                        : "border-[#E4DDD0] bg-[#FAF6EE] text-[#1C1917] hover:border-[#C5DDD1] hover:bg-[#EBF3EF]/60"
                    } ${largeText ? "text-base" : "text-sm"}`}
                  >
                    &ldquo;{chip}&rdquo;
                  </button>
                );
              })}
            </div>
          </div>

          {(chatError || voiceStatusHint) && (
            <p className="mb-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-sm font-medium text-red-700">
              {chatError ?? voiceStatusHint}
            </p>
          )}

          {/* Primary High-Contrast Voice CTA Above Compact Fallback Input */}
          <button
            type="button"
            disabled={
              sending ||
              micPhase === "transcribing" ||
              (micPhase === "listening" && micTarget !== "chat")
            }
            onClick={() => void handleToggleMic("chat")}
            className={`mb-3.5 flex min-h-[60px] w-full items-center justify-center gap-3 rounded-2xl px-6 py-3.5 text-lg font-bold transition-all duration-150 active:scale-[0.99] disabled:opacity-60 ${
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
                <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-white" />
                <Square className="h-5 w-5 fill-current" />
                <span>Sun rahi hoon... (Tap to Send)</span>
                <span
                  aria-hidden="true"
                  className="ml-1 inline-block h-2.5 w-10 overflow-hidden rounded-full bg-red-900/50"
                >
                  <span
                    className="block h-full bg-white transition-all duration-75"
                    style={{ width: `${Math.min(100, Math.round(micLevel * 100))}%` }}
                  />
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
              className={`min-h-[48px] flex-1 rounded-2xl border px-4 text-[#1C1917] placeholder:text-[#8A837A] transition-[font-size,border-color,background-color] duration-200 focus:border-[#1B4D3E] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1B4D3E]/15 ${
                highlightPrivacyPrompt
                  ? "border-[#1B4D3E] bg-[#EBF3EF]/50 ring-2 ring-[#1B4D3E]/20"
                  : "border-[#E4DDD0] bg-[#FAF6EE]"
              } ${largeText ? "text-lg" : "text-sm"}`}
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className={`inline-flex min-h-[48px] items-center justify-center gap-2 rounded-2xl px-5 text-sm font-bold text-white shadow-sm transition active:scale-[0.99] disabled:opacity-50 ${
                highlightPrivacyPrompt
                  ? "bg-[#1B4D3E] ring-2 ring-[#1B4D3E]/30 hover:bg-[#153E32]"
                  : "bg-[#1C1917] hover:bg-stone-800"
              }`}
            >
              <Send className="h-4 w-4" />
              Bhejein
            </button>
          </form>
        </section>

        {/* Medicine Strip Vision Helper */}
        <section className="guardio-card flex flex-col justify-between rounded-3xl border-t-4 border-t-amber-600/80 p-6 lg:col-span-5 sm:p-8">
          <div className="space-y-5">
            <div className="flex items-center gap-3.5 border-b border-[#EFEAE0] pb-4">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-200/90 bg-amber-50 text-amber-800 shadow-sm">
                <Pill className="h-6 w-6" />
              </div>
              <div>
                <h2 className="font-display text-xl font-bold tracking-[-0.015em] text-[#1C1917]">
                  Dawai Strip Helper
                </h2>
                <p className="text-sm text-[#6B655E]">
                  Photo dikhayein, aasan bhasha mein jaanein
                </p>
              </div>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => handleFileChange(e.target.files?.[0] ?? null)}
            />

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex w-full flex-col items-center justify-center gap-2.5 rounded-2xl border-2 border-dashed border-[#D6CFC5] bg-[#FAF8F4] p-5 text-center transition hover:border-[#2D6A4F] hover:bg-[#EBF3EF]/40 active:scale-[0.99]"
            >
              {previewUrl ? (
                <img
                  src={previewUrl}
                  alt="Medicine strip preview"
                  className="max-h-40 rounded-xl object-contain shadow-sm"
                />
              ) : (
                <>
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[#E5E0D8] bg-white text-[#1C1917] shadow-sm">
                    <Camera className="h-6 w-6" />
                  </div>
                  <span className="text-base font-semibold text-[#1C1917]">
                    Dawai ki photo chunein
                  </span>
                  <span className="text-xs text-[#6B655E]">
                    Strip ya bottle ki saaf tasveer upload karein
                  </span>
                </>
              )}
            </button>

            <div className="space-y-1.5">
              <label
                htmlFor="amma-med-q"
                className="block text-sm font-semibold text-[#57524B]"
              >
                Aapka sawaal (Hinglish mein)
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="amma-med-q"
                  type="text"
                  value={medQuestion}
                  onChange={(e) => setMedQuestion(e.target.value)}
                  className={`min-h-[48px] flex-1 rounded-2xl border border-[#E5E0D8] bg-[#FAF8F4] px-4 text-[#1C1917] transition-[font-size,border-color,background-color] duration-200 focus:border-[#1B4D3E] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1B4D3E]/15 ${
                    largeText ? "text-lg" : "text-base"
                  }`}
                />
                <button
                  type="button"
                  disabled={
                    micPhase === "transcribing" ||
                    (micPhase === "listening" && micTarget !== "vision")
                  }
                  onClick={() => void handleToggleMic("vision")}
                  className={`inline-flex min-h-[48px] shrink-0 items-center justify-center gap-2 rounded-2xl px-4 text-sm font-bold shadow-sm transition-all duration-150 active:scale-[0.985] disabled:opacity-60 ${
                    micPhase === "listening" && micTarget === "vision"
                      ? "animate-mic-pulse bg-red-600 text-white ring-2 ring-red-400/60 hover:bg-red-700"
                      : "border border-[#C5DDD1] bg-[#EBF3EF] text-[#1B4D3E] hover:bg-[#DCECE4]"
                  }`}
                  title="Boliye dawai ke baare mein sawaal"
                >
                  {micPhase === "transcribing" && micTarget === "vision" ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : micPhase === "listening" && micTarget === "vision" ? (
                    <>
                      <span className="h-2 w-2 animate-pulse rounded-full bg-white" />
                      <Square className="h-4 w-4 fill-current" />
                    </>
                  ) : (
                    <Mic className="h-4 w-4" />
                  )}
                  <span>
                    {micPhase === "listening" && micTarget === "vision"
                      ? "Send"
                      : "Boliye"}
                  </span>
                </button>
              </div>
            </div>

            <button
              type="button"
              disabled={!selectedFile || scanning}
              onClick={handleScanMedicine}
              className="inline-flex min-h-[56px] w-full items-center justify-center gap-2.5 rounded-2xl bg-[#1C1917] px-5 py-3 text-base font-bold text-white shadow-[0_4px_0_0_rgba(12,10,9,0.85)] transition-all duration-150 hover:bg-stone-800 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none"
            >
              <Upload className="h-5 w-5" />
              {scanning ? "Dawai padh raha hoon..." : "Dawai Padhein"}
            </button>

            {scanError && (
              <div className="rounded-2xl border border-red-200 bg-red-50 p-3.5 text-sm font-medium text-red-700">
                {scanError}
              </div>
            )}

            {scanAnswer && (
              <div className="rounded-2xl border border-[#C5DDD1] bg-[#EBF3EF]/60 p-4">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div className="text-xs font-bold uppercase tracking-wider text-[#1B4D3E]">
                    Guardio Vision Jawaab
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (speakingId === "vision") {
                        stopSpeaking();
                      } else {
                        void speakText(scanAnswer, "vision", true);
                      }
                    }}
                    className={`inline-flex min-h-[48px] items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold transition active:scale-[0.985] ${
                      speakingId === "vision"
                        ? "border-[#1B4D3E] bg-[#1B4D3E] text-white shadow-sm ring-2 ring-[#C5DDD1]"
                        : "border-[#C5DDD1] bg-white text-[#1B4D3E] hover:bg-[#EBF3EF]"
                    }`}
                  >
                    {speakingId === "vision" ? (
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
                <p className={`tabular-nums text-[#1C1917] ${visionTextClass}`}>
                  {renderFormattedText(scanAnswer)}
                </p>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Bottom Row: My Reminders & Privacy Receipts */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        {/* My Reminders */}
        <section className="guardio-card flex h-full flex-col rounded-3xl p-6">
          <div className="mb-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[#EBF3EF] text-[#1B4D3E]">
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
              className={`inline-flex min-h-[48px] items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold transition active:scale-[0.985] ${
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

        {/* Privacy Receipts & Who Checked In */}
        <section className="guardio-card flex h-full flex-col rounded-3xl p-6">
          <div className="mb-4 flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[#F2EFE9] text-[#1C1917]">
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

          {/* Active Privacy Rules */}
          {parentState && parentState.privacy_rules.length > 0 && (
            <div className="mb-4 flex flex-wrap gap-2">
              {parentState.privacy_rules.map((rule) => (
                <span
                  key={rule.id}
                  className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-900"
                >
                  <Lock className="h-3.5 w-3.5" />
                  {rule.blocked_person} cannot see &ldquo;{rule.topic}&rdquo;
                </span>
              ))}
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
                    asked about <strong className="capitalize">{log.topic}</strong>
                  </span>
                  <span
                    className={`inline-flex min-w-[72px] shrink-0 items-center justify-center rounded-full border px-2.5 py-0.5 text-xs font-bold ${
                      log.allowed
                        ? "border-[#C5DDD1] bg-[#EBF3EF] text-[#1B4D3E]"
                        : "border-red-200 bg-red-50 text-red-700"
                    }`}
                  >
                    {log.allowed ? "Shared" : "Blocked"}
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
    </div>
  );
}
