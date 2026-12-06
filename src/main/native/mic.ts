/** Below this peak RMS a take is treated as silence (the renderer recorder uses the same threshold). */
export const SILENCE_RMS = 0.012;

export interface NativeTake { audio: ArrayBuffer; peak: number; durationMs: number }
/** What a push-to-talk press recorded: speech, silence, a helper error, or nothing recorded natively at all. */
export type TakeResult = { kind: 'audio'; take: NativeTake } | { kind: 'silent' } | { kind: 'failed'; code: string } | { kind: 'none' };
interface StopReply { take: number; audio: string; peak: number; durationMs: number }
export interface NativeMicDeps {
  available(): boolean;
  request<T>(request: Record<string, unknown>, timeoutMs: number): Promise<T>;
  log?(event: string, data?: Record<string, unknown>): void;
}

const codeOf = (error: unknown) => { const code = (error as { code?: unknown })?.code; return typeof code === 'string' ? code : 'UNKNOWN'; };

/**
 * Push-to-talk recording in kite-native (Windows): 16 kHz Ogg/Opus, encoded while the key is held, so the upload is
 * ready on release and about half the size of the renderer's WebM. While the helper records, the renderer doesn't.
 * If the helper can't start recording, that press fails and later presses record in the renderer again.
 */
export class NativeMic {
  private takes = new Map<number, Promise<TakeResult>>();
  private recording?: { id: number; started: Promise<string | null> };
  private off = false;
  constructor(private deps: NativeMicDeps) {}
  /** Whether the next press records in the helper. */
  get usable() { return !this.off && this.deps.available(); }
  /** Starts recording take `id`; false when the renderer should record it instead. */
  start(id: number): boolean {
    this.takes.clear(); this.recording = undefined;
    if (!this.usable) return false;
    const started = this.deps.request({ op: 'record-start', take: id }, 3000).then((): null => null, (error: unknown) => {
      const code = codeOf(error);
      this.off = true;
      this.deps.log?.('mic:native:error', { code });
      return code;
    });
    this.recording = { id, started };
    return true;
  }
  stop(id: number) {
    const recording = this.recording;
    if (!recording || recording.id !== id) return;
    this.recording = undefined;
    this.takes.set(id, (async (): Promise<TakeResult> => {
      const startError = await recording.started;
      if (startError) return { kind: 'failed', code: startError };
      let reply: StopReply;
      try { reply = await this.deps.request<StopReply>({ op: 'record-stop' }, 3000); }
      catch (error) { const code = codeOf(error); this.deps.log?.('mic:native:error', { code }); return { kind: 'failed', code }; }
      if (reply.take !== id || typeof reply.audio !== 'string') return { kind: 'failed', code: 'ETAKE' };
      const bytes = Buffer.from(reply.audio, 'base64');
      const take = { audio: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, peak: Number(reply.peak) || 0, durationMs: Number(reply.durationMs) || 0 };
      if (take.peak < SILENCE_RMS) { this.deps.log?.('mic:native:silent', { durationMs: take.durationMs, peakRms: take.peak }); return { kind: 'silent' }; }
      return { kind: 'audio', take };
    })());
  }
  /** Whether take `id` was recorded here (so an empty renderer submission is expected). */
  pending(id: number) { return this.takes.has(id); }
  cancel() {
    const recording = this.recording;
    this.takes.clear(); this.recording = undefined;
    if (recording && this.deps.available()) this.deps.request({ op: 'record-cancel' }, 3000).catch((): void => undefined);
  }
  /** What take `id` recorded; each take is handed out once. */
  async result(id: number): Promise<TakeResult> {
    const pending = this.takes.get(id);
    this.takes.delete(id);
    return pending ?? { kind: 'none' };
  }
}
