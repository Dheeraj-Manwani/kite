/**
 * One end of the brain pipe: requests both ways, replies, and events, over any channel that carries plain objects
 * (Electron's utility-process port today, newline-delimited JSON over stdio or a named pipe from the Rust shell later).
 * Both ends use this class, so the brain can call the host (secrets, the native helper) as easily as the host calls it.
 */
export type Wire =
  | { t: 'req'; id: number; method: string; params: unknown }
  | { t: 'res'; id: number; result: unknown }
  | { t: 'err'; id: number; code: string; message: string }
  | { t: 'evt'; name: string; data: unknown };

export interface Channel {
  send(message: Wire): void;
  listen(listener: (message: Wire) => void): void;
}

/** An error that crosses the pipe as `{code, message}`. Any other error crosses as EINTERNAL, without its message. */
export class RpcError extends Error {
  constructor(readonly code: string, message: string = code) { super(message); this.name = 'RpcError'; }
}

type Fn = (params: never) => unknown;
/** What one side answers: each method takes its params and returns its result, or a promise of it. */
export type Handlers<M> = { [K in keyof M]: M[K] extends (params: infer P) => infer R ? (params: P) => R | Promise<R> : never };
type Params<F> = F extends (params: infer P) => unknown ? P : never;
type Result<F> = F extends (params: never) => infer R ? Awaited<R> : never;

interface Pending { resolve(value: unknown): void; reject(error: Error): void; timer?: ReturnType<typeof setTimeout> }

export class Peer<Local extends { [K in keyof Local]: Fn }, Remote extends { [K in keyof Remote]: Fn }, LocalEvents = Record<string, never>, RemoteEvents = Record<string, never>> {
  private next = 0;
  private pending = new Map<number, Pending>();
  private listeners = new Map<string, Set<(data: unknown) => void>>();
  private closed?: RpcError;

  constructor(private channel: Channel, private handlers: Partial<Handlers<Local>>, private options: { onError?(method: string, error: unknown): void } = {}) {
    channel.listen(message => { void this.receive(message); });
  }

  get open() { return !this.closed; }

  call<K extends keyof Remote & string>(method: K, params: Params<Remote[K]>, timeoutMs = 30_000): Promise<Result<Remote[K]>> {
    if (this.closed) return Promise.reject(this.closed);
    const id = ++this.next;
    return new Promise<Result<Remote[K]>>((resolve, reject) => {
      const pending: Pending = { resolve: resolve as (value: unknown) => void, reject };
      if (timeoutMs > 0) {
        pending.timer = setTimeout(() => { this.pending.delete(id); reject(new RpcError('ETIMEOUT', `${method} timed out`)); }, timeoutMs);
        (pending.timer as { unref?(): void }).unref?.();
      }
      this.pending.set(id, pending);
      try { this.channel.send({ t: 'req', id, method, params }); }
      catch { this.settle(id)?.reject(new RpcError('EDOWN')); }
    });
  }

  emit<K extends keyof LocalEvents & string>(name: K, data: LocalEvents[K]) {
    if (this.closed) return;
    try { this.channel.send({ t: 'evt', name, data }); } catch { /* the other end is gone; its exit is handled there */ }
  }

  on<K extends keyof RemoteEvents & string>(name: K, listener: (data: RemoteEvents[K]) => void) {
    let set = this.listeners.get(name);
    if (!set) this.listeners.set(name, set = new Set());
    set.add(listener as (data: unknown) => void);
    return () => { set.delete(listener as (data: unknown) => void); };
  }

  /** Fails every call still waiting, and every later one, with `code`. */
  close(code = 'ECLOSED') {
    if (this.closed) return;
    this.closed = new RpcError(code);
    for (const id of [...this.pending.keys()]) this.settle(id)?.reject(this.closed);
  }

  private settle(id: number) {
    const pending = this.pending.get(id);
    if (!pending) return undefined;
    this.pending.delete(id);
    if (pending.timer) clearTimeout(pending.timer);
    return pending;
  }

  private async receive(message: Wire) {
    if (!message || typeof message !== 'object') return;
    if (message.t === 'res') { this.settle(message.id)?.resolve(message.result); return; }
    if (message.t === 'err') { this.settle(message.id)?.reject(new RpcError(String(message.code), String(message.message))); return; }
    if (message.t === 'evt') { for (const listener of this.listeners.get(message.name) ?? []) listener(message.data); return; }
    if (message.t !== 'req') return;
    const reply = (wire: Wire) => { if (!this.closed) try { this.channel.send(wire); } catch { /* gone */ } };
    const handler = Object.prototype.hasOwnProperty.call(this.handlers, message.method) ? (this.handlers as Record<string, ((params: unknown) => unknown) | undefined>)[message.method] : undefined;
    if (!handler) { reply({ t: 'err', id: message.id, code: 'EMETHOD', message: `No method ${message.method}` }); return; }
    try { reply({ t: 'res', id: message.id, result: await handler(message.params) ?? null }); }
    catch (error) {
      if (error instanceof RpcError) { reply({ t: 'err', id: message.id, code: error.code, message: error.message }); return; }
      this.options.onError?.(message.method, error);
      reply({ t: 'err', id: message.id, code: 'EINTERNAL', message: 'The brain hit an internal error.' });
    }
  }
}
