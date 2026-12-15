const TARGET_SAMPLE_RATE = 16000;
const SPEECH_RMS_THRESHOLD = 0.015;
const SPEECH_CONFIRM_FRAMES = 2;
const SILENCE_HANGOVER_MS = 850;
const NO_SPEECH_TIMEOUT_MS = 12000;
const MAX_CAPTURE_MS = 25000;

export interface MicCaptureResult {
  audio: Float32Array;
  speechDetected: boolean;
  durationMs: number;
}

export interface ActiveMicSession {
  stop: () => Promise<MicCaptureResult>;
  cancel: () => void;
}

interface StartMicCaptureOptions {
  silenceHangoverMs?: number;
  onLevel?: (level: number) => void;
  onAutoSilence?: (result: MicCaptureResult) => void;
  onNoSpeechTimeout?: () => void;
  onError?: (err: Error) => void;
}

function mergeFloat32Chunks(chunks: Float32Array[], totalLength: number): Float32Array {
  const merged = new Float32Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

async function resampleTo16kMono(
  samples: Float32Array,
  sourceSampleRate: number
): Promise<Float32Array> {
  if (samples.length === 0) return new Float32Array(0);
  if (sourceSampleRate === TARGET_SAMPLE_RATE) {
    return samples;
  }

  const targetLength = Math.max(
    1,
    Math.round((samples.length * TARGET_SAMPLE_RATE) / sourceSampleRate)
  );
  const offlineCtx = new OfflineAudioContext(1, targetLength, TARGET_SAMPLE_RATE);
  const audioBuffer = offlineCtx.createBuffer(1, samples.length, sourceSampleRate);
  audioBuffer.getChannelData(0).set(samples);

  const bufferSource = offlineCtx.createBufferSource();
  bufferSource.buffer = audioBuffer;
  bufferSource.connect(offlineCtx.destination);
  bufferSource.start(0);

  const rendered = await offlineCtx.startRendering();
  return new Float32Array(rendered.getChannelData(0));
}

export async function startMicCapture(
  options: StartMicCaptureOptions
): Promise<ActiveMicSession> {
  if (
    typeof navigator === "undefined" ||
    !navigator.mediaDevices ||
    !navigator.mediaDevices.getUserMedia
  ) {
    throw new Error("Microphone capture is not supported in this browser.");
  }

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });

  let audioCtx: AudioContext;
  try {
    audioCtx = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE });
  } catch {
    audioCtx = new AudioContext();
  }

  if (audioCtx.state === "suspended") {
    await audioCtx.resume();
  }

  const source = audioCtx.createMediaStreamSource(stream);
  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 1024;

  // ScriptProcessorNode fed into a zero-gain node ensures Chromium/Brave fires audio frames reliably.
  const processor = audioCtx.createScriptProcessor(4096, 1, 1);
  const silentSink = audioCtx.createGain();
  silentSink.gain.value = 0;

  source.connect(analyser);
  source.connect(processor);
  processor.connect(silentSink);
  silentSink.connect(audioCtx.destination);

  const chunks: Float32Array[] = [];
  let totalSamples = 0;
  let closed = false;
  let speechDetected = false;
  let consecutiveSpeechFrames = 0;
  const startedAt = Date.now();
  let lastSpeechAt = startedAt;
  const timeDomain = new Float32Array(analyser.fftSize);

  processor.onaudioprocess = (event: AudioProcessingEvent) => {
    if (closed) return;
    const input = event.inputBuffer.getChannelData(0);
    const copy = new Float32Array(input.length);
    copy.set(input);
    chunks.push(copy);
    totalSamples += copy.length;
  };

  let monitorTimer: number | null = null;

  const cleanupAudioGraph = async () => {
    if (monitorTimer !== null) {
      window.clearInterval(monitorTimer);
      monitorTimer = null;
    }
    processor.onaudioprocess = null;
    try {
      source.disconnect();
      analyser.disconnect();
      processor.disconnect();
      silentSink.disconnect();
    } catch {
      // ignore disconnect errors
    }
    for (const track of stream.getTracks()) {
      track.stop();
    }
    if (audioCtx.state !== "closed") {
      try {
        await audioCtx.close();
      } catch {
        // ignore close errors
      }
    }
  };

  const finalize = async (): Promise<MicCaptureResult> => {
    if (closed) {
      return {
        audio: new Float32Array(0),
        speechDetected,
        durationMs: Date.now() - startedAt,
      };
    }
    closed = true;
    const sourceSampleRate = audioCtx.sampleRate;
    await cleanupAudioGraph();
    options.onLevel?.(0);

    const merged = mergeFloat32Chunks(chunks, totalSamples);
    const resampled = await resampleTo16kMono(merged, sourceSampleRate);
    return {
      audio: resampled,
      speechDetected,
      durationMs: Date.now() - startedAt,
    };
  };

  monitorTimer = window.setInterval(() => {
    if (closed) return;

    analyser.getFloatTimeDomainData(timeDomain);
    let sumSq = 0;
    for (let i = 0; i < timeDomain.length; i += 1) {
      const sample = timeDomain[i];
      sumSq += sample * sample;
    }
    const rms = Math.sqrt(sumSq / timeDomain.length);
    const normalizedLevel = Math.min(1, rms * 10);
    options.onLevel?.(normalizedLevel);

    const now = Date.now();
    if (rms >= SPEECH_RMS_THRESHOLD) {
      consecutiveSpeechFrames += 1;
      if (consecutiveSpeechFrames >= SPEECH_CONFIRM_FRAMES) {
        speechDetected = true;
        lastSpeechAt = now;
      }
    } else {
      consecutiveSpeechFrames = 0;
    }

    const silenceHangoverMs = options.silenceHangoverMs ?? SILENCE_HANGOVER_MS;
    if (speechDetected && now - lastSpeechAt >= silenceHangoverMs) {
      void finalize()
        .then((res) => options.onAutoSilence?.(res))
        .catch((err) =>
          options.onError?.(
            err instanceof Error ? err : new Error("Mic processing failed.")
          )
        );
      return;
    }

    if (!speechDetected && now - startedAt >= NO_SPEECH_TIMEOUT_MS) {
      closed = true;
      void cleanupAudioGraph().then(() => {
        options.onLevel?.(0);
        options.onNoSpeechTimeout?.();
      });
      return;
    }

    if (now - startedAt >= MAX_CAPTURE_MS) {
      void finalize()
        .then((res) => options.onAutoSilence?.(res))
        .catch((err) =>
          options.onError?.(
            err instanceof Error ? err : new Error("Mic processing failed.")
          )
        );
    }
  }, 50);

  return {
    stop: finalize,
    cancel: () => {
      if (closed) return;
      closed = true;
      options.onLevel?.(0);
      void cleanupAudioGraph();
    },
  };
}
