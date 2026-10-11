/** A reply is bound to one live item; numeric session IDs cannot identify a replacement. */
export type ReplyTarget = { kind: 'conversation' } | { kind: 'guide' | 'board' | 'task'; id: number; selection?: string[]; revision?: string } | { kind: 'background'; id: string };
export interface ReplyChoice { target: ReplyTarget; label: string; detail: string; resumable?: boolean; active?: boolean; savedId?: string }
export interface ReplyTargets { selected: ReplyTarget | null; choices: ReplyChoice[] }
export const targetKey = (target: ReplyTarget) => target.kind === 'conversation' ? 'conversation' : `${target.kind}:${target.id}`;
export function parseReplyTarget(value: unknown): ReplyTarget | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const v = value as Record<string, unknown>;
  if (!Object.keys(v).every(key => ['kind', 'id', 'selection', 'revision'].includes(key))) return;
  if (v.kind === 'conversation' && Object.keys(v).length === 1) return { kind: 'conversation' };
  if (v.kind === 'background' && typeof v.id === 'string' && /^[a-zA-Z0-9-]{1,100}$/.test(v.id) && Object.keys(v).length === 2) return { kind: 'background', id: v.id };
  if (!['guide', 'board', 'task'].includes(v.kind as string) || !Number.isSafeInteger(v.id) || (v.id as number) < 1) return;
  if (v.kind !== 'board' && (v.selection !== undefined || v.revision !== undefined)) return;
  if (v.selection !== undefined && (!Array.isArray(v.selection) || v.selection.length > 8 || !v.selection.every(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(id)))) return;
  if (v.revision !== undefined && (typeof v.revision !== 'string' || v.revision.length > 100)) return;
  return { kind: v.kind as 'guide' | 'board' | 'task', id: v.id as number, ...(v.selection !== undefined ? { selection: v.selection as string[] } : {}), ...(v.revision !== undefined ? { revision: v.revision as string } : {}) };
}
