import { useCallback, useEffect, useRef, useState } from "react";
import { startMicCapture, type ActiveMicSession } from "../audio/micRecorder";
import {
  whisperClient,
  type DetectedLanguageCode,
  type WhisperLanguageHint,
  type WhisperModelState,
} from "../audio/whisperClient";

export type VoiceCapturePhase = "idle" | "listening" | "transcribing";

export interface VoiceTranscriptionResult {
  text: string;
  detected_language: DetectedLanguageCode;
  latency_ms?: number;
}

export interface StartVoiceCaptureOptions {
  language?: WhisperLanguageHint;
  silenceHangoverMs?: number;
  minSamples?: number;
  onTranscribed: (
    result: VoiceTranscriptionResult,
    audio: Float32Array
  ) => void | Promise<void>;
  onShortAudio?: (audio: Float32Array) => void | Promise<void>;
  onEmptyTranscript?: () => void | Promise<void>;
  onNoSpeechTimeout?: () => void;
  onError?: (err: Error) => void;
}

export interface UseVoiceCaptureReturn {
  phase: VoiceCapturePhase;
  micLevel: number;
  modelState: WhisperModelState;
  start: (options: StartVoiceCaptureOptions) => Promise<void>;
  stopAndTranscribe: () => Promise<void>;
  cancel: () => void;
}

const DEFAULT_MIN_SAMPLES = 1600;
const DEFAULT_SILENCE_HANGOVER_MS = 850;

export function useVoiceCapture(): UseVoiceCaptureReturn {
  const [phase, setPhase] = useState<VoiceCapturePhase>("idle");
  const [micLevel, setMicLevel] = useState(0);
  const [modelState, setModelState] = useState<WhisperModelState>(() =>
    whisperClient.getState()
  );

  const micSessionRef = useRef<ActiveMicSession | null>(null);
  const optionsRef = useRef<StartVoiceCaptureOptions | null>(null);
  const runIdRef = useRef(0);

  useEffect(() => {
    return whisperClient.subscribe(setModelState);
  }, []);

  const cancel = useCallback(() => {
    runIdRef.current += 1;
    if (micSessionRef.current) {
      micSessionRef.current.cancel();
      micSessionRef.current = null;
    }
    optionsRef.current = null;
    setMicLevel(0);
    setPhase("idle");
  }, []);

  const handleCapturedAudio = useCallback(
    async (
      audio: Float32Array,
      runId: number,
      opts: StartVoiceCaptureOptions
    ) => {
      if (runIdRef.current !== runId) return;

      const minSamples = opts.minSamples ?? DEFAULT_MIN_SAMPLES;
      if (audio.length < minSamples) {
        optionsRef.current = null;
        setMicLevel(0);
        setPhase("idle");
        await opts.onShortAudio?.(audio);
        return;
      }

      setMicLevel(0);
      setPhase("transcribing");

      try {
        const transcription = await whisperClient.transcribe(
          audio,
          opts.language ?? "auto"
        );
        if (runIdRef.current !== runId) return;

        optionsRef.current = null;
        setPhase("idle");

        const trimmed = transcription.text.trim();
        if (!trimmed) {
          await opts.onEmptyTranscript?.();
          return;
        }

        await opts.onTranscribed(
          {
            text: trimmed,
            detected_language: transcription.detected_language,
            latency_ms: transcription.latency_ms,
          },
          audio
        );
      } catch (err) {
        if (runIdRef.current !== runId) return;
        optionsRef.current = null;
        setPhase("idle");
        opts.onError?.(
          err instanceof Error
            ? err
            : new Error("Voice transcription failed.")
        );
      }
    },
    []
  );

  const start = useCallback(
    async (options: StartVoiceCaptureOptions): Promise<void> => {
      cancel();
      const runId = runIdRef.current;
      optionsRef.current = options;
      setMicLevel(0);
      setPhase("listening");

      // Keep STT client ready while listening.
      void whisperClient.ensureLoaded().catch(() => {
        // surfaced cleanly via modelState / onError
      });

      try {
        const session = await startMicCapture({
          silenceHangoverMs:
            options.silenceHangoverMs ?? DEFAULT_SILENCE_HANGOVER_MS,
          onLevel: (level) => {
            if (runIdRef.current === runId) {
              setMicLevel(level);
            }
          },
          onAutoSilence: (result) => {
            if (micSessionRef.current === session) {
              micSessionRef.current = null;
            }
            if (runIdRef.current === runId) {
              void handleCapturedAudio(result.audio, runId, options);
            }
          },
          onNoSpeechTimeout: () => {
            if (micSessionRef.current === session) {
              micSessionRef.current = null;
            }
            if (runIdRef.current !== runId) return;
            optionsRef.current = null;
            setMicLevel(0);
            setPhase("idle");
            options.onNoSpeechTimeout?.();
          },
          onError: (err) => {
            if (micSessionRef.current === session) {
              micSessionRef.current = null;
            }
            if (runIdRef.current !== runId) return;
            optionsRef.current = null;
            setMicLevel(0);
            setPhase("idle");
            options.onError?.(err);
          },
        });

        if (runIdRef.current !== runId) {
          session.cancel();
          return;
        }
        micSessionRef.current = session;
      } catch (err) {
        if (runIdRef.current !== runId) return;
        optionsRef.current = null;
        setMicLevel(0);
        setPhase("idle");
        options.onError?.(
          err instanceof Error ? err : new Error("Microphone access failed.")
        );
      }
    },
    [cancel, handleCapturedAudio]
  );

  const stopAndTranscribe = useCallback(async (): Promise<void> => {
    const activeSession = micSessionRef.current;
    const activeOptions = optionsRef.current;
    if (!activeSession || !activeOptions) return;

    const runId = runIdRef.current;
    micSessionRef.current = null;
    setMicLevel(0);

    const result = await activeSession.stop();
    if (runIdRef.current !== runId) return;
    await handleCapturedAudio(result.audio, runId, activeOptions);
  }, [handleCapturedAudio]);

  useEffect(() => {
    return () => {
      cancel();
    };
  }, [cancel]);

  return {
    phase,
    micLevel,
    modelState,
    start,
    stopAndTranscribe,
    cancel,
  };
}
