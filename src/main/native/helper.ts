import { spawn, type ChildProcess } from 'node:child_process';
import { LineClient, SidecarError } from '../guide/uia';
import { helperPath } from './path';

export { helperPath };

/** An unsolicited line from kite-native: input hook events and timing reports. */
export type NativeEvent = Record<string, unknown> & { event: string };
export interface NativeHelperOptions {
  /** Path to kite-native.exe; null when unavailable on this platform. Defaults to the packaged or dev build. */
  executable?: string | null;
  spawn?: typeof spawn;
  log?(event: string, data?: Record<string, unknown>): void;
}

/**
 * Kite's native helper process (native/kite-native): screen capture, input hooks and sound cues over
 * newline-delimited JSON. Started on first use and kept running; restarted after a crash, with the
 * hooks Kite asked for put back. After three failed starts in a row it reports unavailable, and
 * callers fall back to the Electron paths.
 */
export class NativeHelper {
  private child?: ChildProcess;
  private client?: LineClient;
  private starting?: Promise<LineClient>;
  private failures = 0;
  private stopped = false;
  private wanted = { keyboard: false, mouse: false };
  private listeners = new Set<(event: NativeEvent) => void>();
  private restartTimer?: ReturnType<typeof setTimeout>;
  private readonly executable: string | null;
  constructor(private options: NativeHelperOptions = {}) {
    this.executable = options.executable === undefined ? helperPath() : options.executable;
  }
  get available() { return !!this.executable && this.failures < 3 && !this.stopped; }
  onEvent(listener: (event: NativeEvent) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }

  private start(): Promise<LineClient> {
    const executable = this.executable;
    if (!executable) return Promise.reject(new SidecarError('EUNSUPPORTED'));
    const started = performance.now();
    const child = (this.options.spawn ?? spawn)(executable, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.child = child;
    child.stderr?.resume();
    const { stdin, stdout } = child;
    if (!stdin || !stdout) { child.kill(); return Promise.reject(new SidecarError('ESPAWN')); }
    const client = new LineClient(stdin, stdout, () => undefined, event => { for (const listener of this.listeners) listener(event); });
    child.once('error', () => { client.close('ESPAWN'); this.exited(child); });
    child.once('exit', () => { client.close('EEXIT'); this.exited(child); });
    stdin.on('error', () => client.close('EEXIT'));
    return client.request({ op: 'ping' }, 5000).then(() => {
      this.options.log?.('native:start', { ok: true, durationMs: Math.round(performance.now() - started) });
      return client;
    });
  }
  private exited(child: ChildProcess) {
    if (this.child !== child) return;
    this.child = undefined; this.client = undefined; this.starting = undefined;
    if (this.stopped) return;
    this.options.log?.('native:exit', { count: child.exitCode ?? -1 });
    // Hotkeys must survive a helper crash: come back and re-arm the hooks.
    if ((this.wanted.keyboard || this.wanted.mouse) && this.failures < 3) {
      clearTimeout(this.restartTimer);
      this.restartTimer = setTimeout(() => { void this.applyHooks().catch((): void => undefined); }, 300 * (this.failures + 1));
    }
  }
  private ready(): Promise<LineClient> {
    if (this.client) return Promise.resolve(this.client);
    this.starting ??= this.start().then(client => { this.client = client; this.failures = 0; return client; }, error => {
      this.failures++; this.starting = undefined;
      this.options.log?.('native:start', { ok: false, code: error instanceof SidecarError ? error.code : 'ESPAWN' });
      const child = this.child; this.child = undefined; if (child && child.exitCode === null) child.kill();
      throw error;
    });
    return this.starting;
  }
  async request<T>(payload: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
    if (!this.available) throw new SidecarError('EUNSUPPORTED');
    const client = await this.ready(); signal?.throwIfAborted();
    return client.request<T>(payload, timeoutMs, signal);
  }
  /** Turn the global keyboard and mouse hooks on or off; remembered across helper restarts. */
  async setHooks(keyboard: boolean, mouse: boolean) { this.wanted = { keyboard, mouse }; await this.applyHooks(); }
  private async applyHooks() { await this.request({ op: 'hooks', ...this.wanted }, 3000); }
  stop() {
    this.stopped = true; clearTimeout(this.restartTimer);
    const child = this.child; this.client?.close('ECLOSED'); this.child = undefined; this.client = undefined; this.starting = undefined;
    if (child && child.exitCode === null) { child.stdin?.end(); setTimeout(() => { if (child.exitCode === null) child.kill(); }, 500).unref(); }
  }
}

let shared: NativeHelper | undefined;
/** The app-wide helper instance. */
export function nativeHelper(options?: NativeHelperOptions) { return shared ??= new NativeHelper(options); }
