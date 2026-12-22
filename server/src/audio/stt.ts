import WebSocket from "ws";
import { config } from "../config";

export type SpeakerChannel = "caller" | "agent";

export interface TranscriptResult {
  speaker: SpeakerChannel;
  text: string;
  isFinal: boolean;
  speechFinal: boolean;
  start: number;
  duration: number;
  language?: string;
  confidence?: number;
}

// Deepgram closes idle streams after ~10s without data; KeepAlive must beat
// that with margin — 5s covers clock skew and one dropped frame.
const KEEPALIVE_MS = 5_000;
// Reconnect backoff: 400ms, 800ms, 1.6s … capped at 5s. Audio frames that
// arrive while the socket is down are dropped — losing a second of transcript
// is far better than the old behavior (transcription dead for the rest of
// the call after any network blip).
const RECONNECT_BASE_MS = 400;
const RECONNECT_MAX_MS = 5_000;

/**
 * One Deepgram live transcription connection per audio channel.
 * Sends raw s16le 16 kHz mono PCM; receives Results messages.
 * Caller and agent are separate connections (clean speaker labels,
 * no diarization needed).
 *
 * Reconnects automatically with backoff when the socket drops mid-call —
 * streams only stop when close() is called (call end).
 */
export class DeepgramLiveStream {
  private ws?: WebSocket;
  private keepAlive?: NodeJS.Timeout;
  private reconnectTimer?: NodeJS.Timeout;
  private closed = false;
  private attempts = 0;
  /** Lifetime reconnect count for this stream — pipeline surfaces it in metrics. */
  reconnects = 0;

  constructor(
    private readonly speaker: SpeakerChannel,
    private readonly onResult: (r: TranscriptResult) => void,
    private readonly onError: (e: Error) => void
  ) {}

  open(): void {
    this.connect();
  }

  private connect(): void {
    if (this.closed) return;
    const params = new URLSearchParams({
      model: config.dgModel,
      language: config.dgLanguage,
      encoding: "linear16",
      sample_rate: "16000",
      channels: "1",
      interim_results: "true",
      endpointing: config.dgEndpointing,
      utterance_end_ms: "1500",
      vad_events: "true",
      smart_format: "true",
      mip_opt_out: "true",
      tag: `rhlf-${this.speaker}`,
    });
    // Bias language detection toward the only two languages this operation
    // uses. In `multi` mode hints narrow the search without restricting
    // mid-sentence code-switching.
    params.append("language_hint", "en");
    params.append("language_hint", "es");
    const url = `wss://api.deepgram.com/v1/listen?${params}`;

    const ws = new WebSocket(url, {
      headers: { Authorization: `Token ${config.deepgramApiKey}` },
    });
    this.ws = ws;

    ws.on("open", () => {
      this.attempts = 0;
      clearInterval(this.keepAlive);
      // Deepgram closes idle streams; KeepAlive covers silence/holds.
      this.keepAlive = setInterval(() => {
        if (this.ws?.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({ type: "KeepAlive" }));
        }
      }, KEEPALIVE_MS);
    });

    ws.on("message", (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type !== "Results") return;
        const alt = msg.channel?.alternatives?.[0];
        if (!alt || !alt.transcript) return;
        this.onResult({
          speaker: this.speaker,
          text: alt.transcript,
          isFinal: Boolean(msg.is_final),
          speechFinal: Boolean(msg.speech_final),
          start: msg.start ?? 0,
          duration: msg.duration ?? 0,
          language: alt.languages?.[0],
          confidence: alt.confidence,
        });
      } catch {
        /* non-JSON frame */
      }
    });

    ws.on("error", (err) => {
      // ws always emits "close" after "error" — the close handler decides
      // whether to reconnect, so just report here.
      if (!this.closed) this.onError(err);
    });

    ws.on("close", (code, reason) => {
      clearInterval(this.keepAlive);
      if (this.closed || this.ws !== ws) return;
      this.reconnects++;
      this.onError(
        new Error(`Deepgram ${this.speaker} stream closed (${code} ${reason}) — reconnecting`)
      );
      const delay = Math.min(RECONNECT_BASE_MS * 2 ** this.attempts, RECONNECT_MAX_MS);
      this.attempts++;
      this.reconnectTimer = setTimeout(() => this.connect(), delay);
    });
  }

  send(pcm: Buffer): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(pcm);
  }

  /** True when the socket is live — used for capture-health reporting. */
  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  close(): void {
    this.closed = true;
    clearInterval(this.keepAlive);
    clearTimeout(this.reconnectTimer);
    try {
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: "CloseStream" }));
      }
      this.ws?.close();
    } catch {
      /* already closed */
    }
  }
}
