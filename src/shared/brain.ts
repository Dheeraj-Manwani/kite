import type { KeyStatus, ModelEntry, ProviderId, SecretId, VoiceChoice } from './types';

/**
 * The contract between Kite's brain (TypeScript, a Node process) and its host (Electron main today, the Rust shell from
 * Phase 3). Requests go both ways over one pipe (see `rpc.ts`); every params and result value is plain JSON.
 * Error codes: EARGS bad params, ENOKEY no key saved, EPROVIDER the provider failed, EMETHOD unknown method,
 * ETIMEOUT, EDOWN the other side is gone, EINTERNAL anything else (its details stay on the side that failed).
 */

/** What the host asks the brain. */
export interface BrainMethods {
  ping(params: Record<string, never>): { runtime: string; pid: number; uptimeMs: number; rssMb: number };
  /** Checks a saved key with the smallest real request. */
  'providers.test'(params: { provider: SecretId; voiceId?: string }): { status: KeyStatus };
  /** The models a provider's key can use. */
  'models.list'(params: { provider: ProviderId }): ModelEntry[];
  /** The Cartesia voices the saved key can use. */
  'voices.list'(params: Record<string, never>): VoiceChoice[];
}

/** What the brain asks the host: what only the shell owns. */
export interface HostMethods {
  /** A saved API key (OS-encrypted by the host), or null. */
  'secrets.get'(params: { id: SecretId }): { key: string | null };
}

/** What the brain says unasked. */
export interface BrainEvents {
  /** The brain can take requests. `bootMs` is from its process start. */
  ready: { bootMs: number; runtime: string };
}
