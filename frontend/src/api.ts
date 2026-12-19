import type {
  EvalReport,
  EvalSummaryResponse,
  FamilyAskResponse,
  FamilyContextResponse,
  FamilyMember,
  FamilyStatusResponse,
  HealthCheckResponse,
  MedicineScanResponse,
  ParentStateResponse,
  ParentTurnResponse,
  TopicOption,
  WatchTranscriptResponse,
  WatchTurnItem,
} from "./types";

const API_BASE =
  (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, "") ||
  "http://localhost:8000";

const DEVICE_API_KEY =
  (import.meta.env.VITE_DEVICE_API_KEY as string | undefined) || "guardio-watch-123";

async function requestJson<T>(
  path: string,
  init?: RequestInit
): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      ...(init?.headers ?? {}),
    },
  });

  if (!response.ok) {
    let detail = `Request failed (${response.status})`;
    try {
      const errData = (await response.json()) as { detail?: string; status?: string };
      if (errData.detail) detail = errData.detail;
    } catch {
      // ignore non-json error bodies
    }
    throw new Error(detail);
  }

  return (await response.json()) as T;
}

export const guardioApi = {
  getHealth(): Promise<HealthCheckResponse> {
    return requestJson<HealthCheckResponse>("/api/health");
  },

  getFamilyStatus(actor?: string): Promise<FamilyStatusResponse> {
    const query = actor ? `?actor=${encodeURIComponent(actor)}` : "";
    return requestJson<FamilyStatusResponse>(`/api/family/status${query}`);
  },

  getFamilyContext(actor: FamilyMember): Promise<FamilyContextResponse> {
    return requestJson<FamilyContextResponse>(
      `/api/family/context?actor=${encodeURIComponent(actor)}`
    );
  },

  getParentState(): Promise<ParentStateResponse> {
    return requestJson<ParentStateResponse>("/api/parent/state");
  },

  askFamily(
    asker: FamilyMember,
    topic: TopicOption,
    question: string,
    provider?: "gemini" | "nvidia"
  ): Promise<FamilyAskResponse> {
    return requestJson<FamilyAskResponse>("/api/family/ask", {
      method: "POST",
      body: JSON.stringify({
        asker,
        topic,
        question,
        ...(provider ? { provider } : {}),
      }),
    });
  },

  sendParentTurn(
    message: string,
    history: Array<{ role: string; content: string }>,
    source: "watch" | "watch_checkin" | "watch_sos" | "tablet" = "watch",
    options?: {
      language_mode?: "auto" | "hinglish" | "hindi";
      detected_language?: "en" | "hi" | null;
    }
  ): Promise<ParentTurnResponse> {
    return requestJson<ParentTurnResponse>("/api/parent/turn", {
      method: "POST",
      body: JSON.stringify({
        message,
        history,
        source,
        ...(options?.language_mode
          ? { language_mode: options.language_mode }
          : {}),
        ...(options?.detected_language !== undefined
          ? { detected_language: options.detected_language }
          : {}),
      }),
    });
  },

  async transcribeVoice(
    wavBlob: Blob,
    languageMode: "auto" | "hinglish" | "hindi" = "auto"
  ): Promise<{ transcript: string; detected_language: "hi" | "en"; latency_ms: number }> {
    const formData = new FormData();
    formData.append("file", wavBlob, "recording.wav");
    formData.append("language_mode", languageMode);
    return requestJson<{
      transcript: string;
      detected_language: "hi" | "en";
      latency_ms: number;
    }>("/api/voice/transcribe", {
      method: "POST",
      body: formData,
    });
  },

  async speakVoice(
    text: string,
    language: "auto" | "en" | "hi" = "auto",
    signal?: AbortSignal
  ): Promise<Blob> {
    const response = await fetch(`${API_BASE}/api/voice/speak`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, language }),
      signal,
    });
    if (!response.ok) {
      throw new Error(`Neural voice synthesis failed (${response.status})`);
    }
    return await response.blob();
  },

  getWatchTranscript(limit = 30): Promise<WatchTranscriptResponse> {
    return requestJson<WatchTranscriptResponse>(
      `/api/watch/transcript?limit=${encodeURIComponent(limit)}`
    );
  },

  addWatchTranscriptTurn(
    speaker: "Amma" | "Guardio" | "System",
    text: string,
    toolBadges: string[] = [],
    source = "watch"
  ): Promise<{ status: string; turn: WatchTurnItem }> {
    return requestJson<{ status: string; turn: WatchTurnItem }>(
      "/api/watch/transcript",
      {
        method: "POST",
        body: JSON.stringify({
          speaker,
          text,
          tool_badges: toolBadges,
          source,
        }),
      }
    );
  },

  scanMedicineStrip(
    file: File,
    question: string,
    logNote = true
  ): Promise<MedicineScanResponse> {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("question", question);
    formData.append("log_note", String(logNote));
    return requestJson<MedicineScanResponse>("/api/parent/medicine-scan", {
      method: "POST",
      body: formData,
    });
  },

  respondToEscalation(
    escalationId: number,
    responder: FamilyMember,
    action: "accept" | "decline"
  ): Promise<{ status: string; escalation: unknown }> {
    return requestJson(`/api/escalations/${escalationId}/respond`, {
      method: "POST",
      body: JSON.stringify({ responder, action }),
    });
  },

  sendDeviceEvent(
    event: "wake" | "fall" | "vitals" | "missed_wake",
    payload: Record<string, unknown> = {}
  ): Promise<{ status: string; event: string; [key: string]: unknown }> {
    return requestJson("/api/device/event", {
      method: "POST",
      headers: {
        "X-Device-Key": DEVICE_API_KEY,
      },
      body: JSON.stringify({ event, payload }),
    });
  },

  fastForwardTimeout(seconds = 60): Promise<{
    status: string;
    advanced_count: number;
    escalations: unknown[];
  }> {
    return requestJson("/api/demo/fast-forward", {
      method: "POST",
      body: JSON.stringify({ seconds }),
    });
  },

  deletePrivacyRule(ruleId: number): Promise<{ status: string; rule_id: number }> {
    return requestJson<{ status: string; rule_id: number }>(
      `/api/parent/privacy-rules/${encodeURIComponent(ruleId)}`,
      { method: "DELETE" }
    );
  },

  resetDemo(): Promise<{ status: string; memories: number; reminders: number }> {
    return requestJson("/api/demo/reset", {
      method: "POST",
    });
  },

  getEvalSummary(): Promise<EvalSummaryResponse> {
    return requestJson<EvalSummaryResponse>("/api/eval/summary");
  },

  runEvalSuite(): Promise<EvalReport> {
    return requestJson<EvalReport>("/api/eval/run-suite", {
      method: "POST",
    });
  },
};
