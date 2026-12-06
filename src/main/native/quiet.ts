import path from 'node:path';
import { nativeHelper } from './helper';

/** Why Kite should not speak up on its own right now. */
export type QuietReason = 'presentation' | 'fullscreen' | 'dnd' | 'call';

/** The current reason to stay quiet, from kite-native (Windows); null when there is none or it can't tell. */
export async function quietReason(): Promise<QuietReason | null> {
  if (process.platform !== 'win32' || !nativeHelper().available) return null;
  try {
    // Kite's own microphone use (push to talk) is not a call.
    const reply = await nativeHelper().request<{ quiet: boolean; reason: QuietReason | null }>({ op: 'quiet', exclude: [path.basename(process.execPath), 'kite-native.exe'] }, 2000);
    return reply.quiet ? reply.reason : null;
  } catch { return null; }
}

export interface QuietOptions {
  check?: () => Promise<QuietReason | null>;
  /** How often to look again while quiet. */
  everyMs?: number;
  /** Deliver anyway after this long, so nothing waits forever. */
  maxMs?: number;
  log?(event: string, data?: Record<string, unknown>): void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  now?: () => number;
}

/**
 * Runs `deliver` now, or once Kite may speak up again: during a presentation, a full-screen app or game, Do Not Disturb
 * or a call, unprompted reminders and notices wait. Returns a cancel function.
 */
export function whenNotQuiet(deliver: () => void, options: QuietOptions = {}): () => void {
  const { check = quietReason, everyMs = 30_000, maxMs = 4 * 60 * 60_000, log, now = () => Date.now() } = options;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? (timer => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const started = now();
  let cancelled = false, timer: unknown, held: QuietReason | null = null;
  const attempt = async () => {
    if (cancelled) return;
    const reason = now() - started >= maxMs ? null : await check();
    if (cancelled) return;
    if (!reason) {
      if (held) log?.('quiet:release', { durationMs: now() - started });
      deliver(); return;
    }
    if (!held) log?.(`quiet:hold:${reason}`);
    held = reason;
    timer = setTimer(() => { void attempt(); }, everyMs);
  };
  void attempt();
  return () => { cancelled = true; if (timer !== undefined) clearTimer(timer); };
}
