import type { SpeechPosition, VoiceEvent } from '../../shared/types';
import type { NativeEvent } from './helper';

export interface NativeSpeechDeps {
  available(): boolean;
  request(request: Record<string, unknown>, timeoutMs: number): Promise<unknown>;
  /** Delivers a playback position to the renderer (not logged: it arrives about 30 times a second). */
  send(event: VoiceEvent): void;
  log?(event: string, data?: Record<string, unknown>): void;
}

/** Events after which nothing that was speaking should still be heard. */
const INTERRUPTS = new Set(['ptt:start', 'text:start', 'voice:aborted', 'guide:announce', 'model:changed', 'approval:resume']);

/**
 * Spoken answers play from kite-native (Windows) instead of the renderer's Web Audio: audio starts once 30 ms is
 * queued instead of behind a fixed 100 ms lead. The renderer still gets every TTS event, without the audio, plus
 * `tts:position` events from the helper that drive its mouth animation, word reveal and started/ended reports.
 * After a helper failure the rest of the session plays in the renderer again.
 */
export class NativeSpeech {
  private next = 0;
  private current?: { stream: number; id: number };
  private off = false;
  constructor(private deps: NativeSpeechDeps) {}

  /** Plays a TTS event's audio natively and returns the event to send on to the renderer. */
  route(event: VoiceEvent): VoiceEvent {
    if (INTERRUPTS.has(event.type)) { this.stop(); return event; }
    if (event.type === 'tts:start') {
      this.stop();
      if (this.off || !this.deps.available()) return event;
      const stream = ++this.next;
      this.current = { stream, id: event.id };
      this.deps.request({ op: 'speech-start', stream }, 3000).catch((error: unknown) => this.failed(stream, error));
      return { ...event, speechStream: stream };
    }
    const current = this.current;
    if (!current || current.id !== event.id) return event;
    if (event.type === 'tts:chunk' && event.audio) {
      this.deps.request({ op: 'speech-chunk', stream: current.stream, audio: Buffer.from(event.audio).toString('base64') }, 3000)
        .catch((error: unknown) => this.failed(current.stream, error));
      return { ...event, audio: undefined, speechStream: current.stream };
    }
    if (event.type === 'tts:done') {
      this.deps.request({ op: 'speech-done', stream: current.stream }, 3000).catch((error: unknown) => this.failed(current.stream, error));
      return { ...event, speechStream: current.stream };
    }
    if (event.type === 'tts:stop' || event.type === 'tts:error') this.stop();
    return event;
  }

  /** Stops the stream playing now, or only `stream` when given. */
  stop(stream?: number) {
    const current = this.current;
    if (!current || (stream !== undefined && stream !== current.stream)) return;
    this.current = undefined;
    this.deps.request({ op: 'speech-stop', stream: current.stream }, 3000).catch((): void => undefined);
  }

  /** A `speech` event from kite-native. */
  position(event: NativeEvent) {
    const current = this.current;
    if (event.event !== 'speech' || !current || event.stream !== current.stream) return;
    const state = event.state === 'started' || event.state === 'ended' ? event.state : 'playing';
    const position: SpeechPosition = { state, elapsed: Number(event.elapsed) || 0, played: Number(event.played) || 0, level: Number(event.level) || 0 };
    if (state === 'ended') this.current = undefined;
    this.deps.send({ type: 'tts:position', id: current.id, speechStream: current.stream, position });
  }

  private failed(stream: number, error: unknown) {
    const current = this.current;
    if (!current || current.stream !== stream) return;
    const code = (error as { code?: unknown })?.code;
    this.deps.log?.('speech:native:error', { code: typeof code === 'string' ? code : 'UNKNOWN' });
    this.off = true;
    this.stop();
    this.deps.send({ type: 'tts:position', id: current.id, speechStream: stream, position: { state: 'failed', elapsed: 0, played: 0, level: 0 } });
  }
}
