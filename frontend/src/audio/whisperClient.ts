import { guardioApi } from "../api";

export type WhisperLanguageMode = "auto" | "hinglish" | "hindi";
export type DetectedLanguageCode = "en" | "hi";
export type WhisperModelStatus = "unloaded" | "loading" | "ready" | "error";
export type WhisperLanguageHint = WhisperLanguageMode | "en" | "hi";

export interface WhisperTranscribeResult {
  text: string;
  detected_language: DetectedLanguageCode;
  latency_ms?: number;
}

export interface WhisperModelState {
  status: WhisperModelStatus;
  progress: number;
  backend: "gemini" | "webgpu" | "wasm" | null;
  error: string | null;
}

type StateListener = (state: WhisperModelState) => void;

/** Encode mono 16kHz Float32 PCM samples into a compact PCM16 WAV Blob. */
export function encodePcm16Wav(
  samples: Float32Array,
  sampleRate = 16000
): Blob {
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(
      offset,
      clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff,
      true
    );
    offset += 2;
  }

  return new Blob([buffer], { type: "audio/wav" });
}

class VoiceSttClient {
  private state: WhisperModelState = {
    status: "ready",
    progress: 100,
    backend: "gemini",
    error: null,
  };
  private listeners = new Set<StateListener>();

  getState(): WhisperModelState {
    return this.state;
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  ensureLoaded(): Promise<void> {
    return Promise.resolve();
  }

  async transcribe(
    audio: Float32Array,
    language: WhisperLanguageHint = "auto"
  ): Promise<WhisperTranscribeResult> {
    const wavBlob = encodePcm16Wav(audio, 16000);
    const mode: WhisperLanguageMode =
      language === "hindi" || language === "hi"
        ? "hindi"
        : language === "hinglish"
          ? "hinglish"
          : "auto";
    const res = await guardioApi.transcribeVoice(wavBlob, mode);
    return {
      text: res.transcript,
      detected_language: res.detected_language,
      latency_ms: res.latency_ms,
    };
  }
}

export const whisperClient = new VoiceSttClient();
