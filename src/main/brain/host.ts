import { app, utilityProcess, type UtilityProcess } from 'electron';
import path from 'node:path';
import type { BrainEvents, BrainMethods, HostMethods } from '../../shared/brain';
import { Peer, RpcError, type Handlers, type Wire } from '../../shared/rpc';

type BrainPeer = Peer<HostMethods, BrainMethods, Record<string, never>, BrainEvents>;
type Params<K extends keyof BrainMethods> = Parameters<BrainMethods[K]>[0];
type Result<K extends keyof BrainMethods> = ReturnType<BrainMethods[K]>;

export interface BrainHostOptions {
  handlers: Handlers<HostMethods>;
  log?(event: string, data?: Record<string, unknown>): void;
  /** The built brain bundle; defaults to brain.js beside main.js. */
  path?: string;
}

/**
 * Starts Kite's brain (src/brain) as an Electron utility process and talks to it over its message port. Started at
 * launch and on demand after that; a brain that exits is started again on the next call. Three failed starts or
 * crashes in a row (with no successful start between) leave it down, and calls fail with EDOWN.
 */
export class BrainHost {
  private peer?: BrainPeer;
  private child?: UtilityProcess;
  private starting?: Promise<BrainPeer>;
  private failures = 0;
  private stopped = false;
  constructor(private options: BrainHostOptions) {}

  get available() { return !this.stopped && this.failures < 3; }

  call<K extends keyof BrainMethods & string>(method: K, params: Params<K>, timeoutMs?: number): Promise<Result<K>> {
    return this.ready().then(peer => peer.call(method, params as never, timeoutMs) as Promise<Result<K>>);
  }

  ready(): Promise<BrainPeer> {
    if (this.peer?.open) return Promise.resolve(this.peer);
    return this.starting ??= this.start().finally(() => { this.starting = undefined; });
  }

  stop() {
    this.stopped = true;
    this.peer?.close('EDOWN');
    this.child?.kill();
  }

  private start(): Promise<BrainPeer> {
    if (!this.available) return Promise.reject(new RpcError('EDOWN'));
    const log = this.options.log ?? (() => undefined);
    const startedAt = performance.now();
    return new Promise<BrainPeer>((resolve, reject) => {
      let settled = false;
      const child = utilityProcess.fork(this.options.path ?? path.join(__dirname, 'brain.js'), [], {
        serviceName: 'Kite brain', stdio: app.isPackaged ? 'ignore' : 'inherit', execArgv: ['--max-old-space-size=512'],
      });
      this.child = child;
      const peer: BrainPeer = new Peer<HostMethods, BrainMethods, Record<string, never>, BrainEvents>({ send: message => child.postMessage(message), listen: listener => child.on('message', message => listener(message as Wire)) }, this.options.handlers);
      const fail = (code: string) => {
        if (settled) return; settled = true;
        this.failures++; peer.close('EDOWN'); child.kill();
        log('brain:error', { code, count: this.failures });
        reject(new RpcError('EDOWN'));
      };
      const timer = setTimeout(() => fail('ESTART'), 15_000);
      peer.on('ready', info => {
        if (settled) return; settled = true; clearTimeout(timer);
        this.failures = 0; this.peer = peer;
        log('brain:ready', { durationMs: Math.round(performance.now() - startedAt), bootMs: info.bootMs });
        resolve(peer);
      });
      child.on('exit', code => {
        clearTimeout(timer);
        if (!settled) { fail('EEXIT'); return; }
        peer.close('EDOWN');
        if (this.peer === peer) this.peer = undefined;
        if (this.child === child) this.child = undefined;
        if (!this.stopped) { this.failures++; log('brain:exit', { exitCode: code, count: this.failures }); }
      });
    });
  }
}
