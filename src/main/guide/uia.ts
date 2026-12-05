import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import type { ScreenBounds } from '../../shared/types';
import type { UiElement } from './grounding';
import { uiaScript } from './uiaScript';
import { helperPath } from '../native/path';
export class SidecarError extends Error { constructor(readonly code: string) { super(code); } }
const aborted = () => new DOMException('Aborted', 'AbortError');
interface Pending { resolve(value: unknown): void; reject(error: unknown): void; timer: ReturnType<typeof setTimeout>; cleanup(): void }
/** Correlates newline-delimited JSON requests and replies by id. */
export class LineClient {
  private pending = new Map<number, Pending>();
  private sequence = 0;
  private closed = false;
  /** `onEvent` receives unsolicited lines that carry an `event` name and no id (kite-native's input hooks). */
  constructor(private input: Writable, output: Readable, private timedOut: () => void = () => undefined, private onEvent?: (message: Record<string, unknown> & { event: string }) => void) {
    readline.createInterface({ input: output }).on('line', line => this.receive(line));
  }
  private receive(line: string) {
    let message: { id?: unknown; ok?: unknown; error?: unknown };
    try { message = JSON.parse(line); } catch { return; }
    if (this.onEvent && typeof message?.id !== 'number' && typeof (message as { event?: unknown })?.event === 'string') { this.onEvent(message as Record<string, unknown> & { event: string }); return; }
    const entry = typeof message?.id === 'number' ? this.pending.get(message.id) : undefined;
    if (!entry) return;
    this.pending.delete(message.id as number); clearTimeout(entry.timer); entry.cleanup();
    if (message.ok === true) entry.resolve(message);
    else entry.reject(new SidecarError(typeof message.error === 'string' && /^E[A-Z]{2,20}$/.test(message.error) ? message.error : 'EUIA'));
  }
  request<T>(payload: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
    if (this.closed) return Promise.reject(new SidecarError('ECLOSED'));
    if (signal?.aborted) return Promise.reject(aborted());
    return new Promise<T>((resolve, reject) => {
      const id = ++this.sequence;
      const abort = () => { if (this.pending.delete(id)) { clearTimeout(timer); reject(aborted()); } };
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        signal?.removeEventListener('abort', abort); reject(new SidecarError('ETIMEOUT')); this.timedOut();
      }, timeoutMs);
      this.pending.set(id, { resolve: value => resolve(value as T), reject, timer, cleanup: () => signal?.removeEventListener('abort', abort) });
      signal?.addEventListener('abort', abort, { once: true });
      // ASCII only: the sidecar reads stdin in the console code page, so non-ASCII text travels as \u escapes.
      this.input.write(JSON.stringify({ ...payload, id }).replace(/[\u007f-￿]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + '\n');
    });
  }
  close(code = 'ECLOSED') {
    this.closed = true;
    for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.cleanup(); entry.reject(new SidecarError(code)); }
    this.pending.clear();
  }
}
export interface UiaWindow { title: string; process: string; pid: number; rect: ScreenBounds }
export interface UiaSnapshot { window: UiaWindow; elements: UiElement[]; ms: number }
export type Box = [number, number, number, number];
interface RawSnapshot { window: Omit<UiaWindow, 'rect'> & { rect: Box }; elements: (Omit<UiElement, 'rect'> & { rect: Box })[]; ms: number }
export interface UiaOptions {
  directory: string; excludePid: number;
  /** Converts the sidecar's physical coordinates for the reported DPI awareness. */
  toDip(rect: ScreenBounds, awareness: string): ScreenBounds;
  spawn?: typeof spawn; idleMs?: number; timeoutMs?: number; startMs?: number;
  /** Another script speaking the same protocol (the task agent's); defaults to the read-only guide script. */
  script?: string; name?: string;
  /**
   * kite-native.exe, which serves the same protocol as `kite-native --sidecar <name>` with no PowerShell; null forces
   * the PowerShell script. Defaults to the packaged or dev build. If it fails to start, the script is used instead.
   */
  native?: string | null;
  log?(event: string, data?: Record<string, unknown>): void;
}
const bounds = ([x, y, width, height]: Box): ScreenBounds => ({ x, y, width, height });
/** Lazily started, restartable UI Automation reader. Windows only; elsewhere every snapshot is null. */
export class UiaClient {
  private child?: ChildProcess;
  private client?: LineClient;
  private starting?: Promise<LineClient>;
  private awareness = 'unaware';
  private failures = 0;
  private nativeFailed = false;
  private idle?: ReturnType<typeof setTimeout>;
  /** Code of the last failed snapshot (e.g. EKITE when Kite itself is in front), cleared on success. */
  lastError?: string;
  constructor(private options: UiaOptions) {}
  get supported() { return process.platform === 'win32' && this.failures < 3; }
  /** The native sidecar when available and not yet failed, else Windows PowerShell running the script. */
  private async command(): Promise<{ executable: string; args: string[]; native: boolean }> {
    const native = this.options.native === undefined ? helperPath() : this.options.native;
    if (native && !this.nativeFailed) return { executable: native, args: ['--sidecar', this.options.name ?? 'uia'], native: true };
    const script = this.options.script ?? uiaScript;
    const file = path.join(this.options.directory, `${this.options.name ?? 'uia'}-${createHash('sha256').update(script).digest('hex').slice(0, 12)}.ps1`);
    await mkdir(this.options.directory, { recursive: true });
    await writeFile(file, script, 'utf8');
    const executable = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return { executable, args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], native: false };
  }
  private async start(): Promise<LineClient> {
    const { executable, args, native } = await this.command();
    const child = (this.options.spawn ?? spawn)(executable, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.child = child;
    // stderr can contain local paths; drain it without logging.
    child.stderr?.resume();
    const client = new LineClient(child.stdin, child.stdout, () => this.stop('ETIMEOUT'));
    child.once('error', () => { client.close('ESPAWN'); if (this.child === child) this.reset(); });
    child.once('exit', () => { client.close('EEXIT'); if (this.child === child) this.reset(); });
    child.stdin.on('error', () => client.close('EEXIT'));
    // A native sidecar that can't start falls back to the PowerShell script on the next try.
    const ping = await client.request<{ awareness?: string }>({ op: 'ping' }, this.options.startMs ?? 20000).catch((error: unknown) => {
      if (native) this.nativeFailed = true;
      throw error;
    });
    this.awareness = typeof ping.awareness === 'string' ? ping.awareness : 'unaware';
    return client;
  }
  private reset() { this.child = undefined; this.client = undefined; this.starting = undefined; }
  private async ready(): Promise<LineClient> {
    if (this.client) return this.client;
    this.starting ??= this.start().then(client => { this.client = client; this.failures = 0; this.options.log?.('guide:sidecar', { ok: true }); return client; },
      error => { this.failures++; this.options.log?.('guide:sidecar', { ok: false, code: error instanceof SidecarError ? error.code : 'ESPAWN' }); this.stop(); throw error; });
    return this.starting;
  }
  /** Interactive controls of the foreground window (or a specific top-level window) and its popups, in DIP. */
  async snapshot(signal?: AbortSignal, hwnd?: number): Promise<UiaSnapshot | null> {
    if (!this.supported) return null;
    clearTimeout(this.idle);
    try {
      const client = await this.ready(); signal?.throwIfAborted();
      const raw = await client.request<RawSnapshot>({ op: 'snapshot', excludePid: this.options.excludePid, limit: 800, ...(hwnd ? { hwnd } : {}) }, this.options.timeoutMs ?? 6000, signal);
      const toDip = (box: Box) => this.options.toDip(bounds(box), this.awareness);
      this.lastError = undefined;
      return { window: { ...raw.window, rect: toDip(raw.window.rect) }, ms: raw.ms,
        elements: raw.elements.map(e => ({ ...e, name: e.name ?? '', automationId: e.automationId ?? '', help: e.help ?? '', rect: toDip(e.rect) })) };
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error;
      this.lastError = error instanceof SidecarError ? error.code : 'EUIA';
      return null;
    } finally {
      // Overlapping snapshots must not orphan an older idle timer.
      clearTimeout(this.idle);
      if (this.child) this.idle = setTimeout(() => this.stop(), this.options.idleMs ?? 120_000);
    }
  }
  /** One raw request (for scripts with more operations). Sidecar errors reject with SidecarError. */
  async request<T>(payload: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
    if (!this.supported) throw new SidecarError('EUNSUPPORTED');
    clearTimeout(this.idle);
    try { const client = await this.ready(); signal?.throwIfAborted(); return await client.request<T>(payload, timeoutMs, signal); }
    finally { clearTimeout(this.idle); if (this.child) this.idle = setTimeout(() => this.stop(), this.options.idleMs ?? 120_000); }
  }
  /** Physical sidecar rectangle to global DIP. */
  dip(box: Box) { return this.options.toDip(bounds(box), this.awareness); }
  stop(code = 'ECLOSED') {
    clearTimeout(this.idle);
    const child = this.child; this.client?.close(code); this.reset();
    if (child && child.exitCode === null) { child.stdin?.end(); child.kill(); }
  }
}
