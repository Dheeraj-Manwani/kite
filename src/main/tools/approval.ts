import { randomUUID } from 'node:crypto';
import type { ApprovalCard, ToolDecision } from '../../shared/types';
import type { TaskScope } from '../../shared/agent';
export type ApprovalPolicy = { defaults: { info: boolean; action: boolean; 'sensitive-read': boolean }; tools: Record<string, boolean> };
export const approvalPolicy: ApprovalPolicy = { defaults: { info: false, action: true, 'sensitive-read': true }, tools: { read_clipboard: true } };
export function needsApproval(tool: { name: string; kind: 'info' | 'action' | 'sensitive-read'; approvalRequired?: boolean }, config = approvalPolicy) { if (['type_text', 'read_clipboard', 'write_clipboard', 'read_screen', 'show_me_how', 'do_task'].includes(tool.name)) return true; return tool.approvalRequired ?? config.tools[tool.name] ?? config.defaults[tool.kind]; }
export function classifyApproval(text: string): 'approve' | 'deny' | 'question' | 'change' | 'new-request' | 'later' | 'review' | 'ambiguous' {
  const s = text.toLowerCase().trim().replace(/[.!?,]+$/g, '').replace(/’/g, "'").replace(/\s+/g, ' ');
  if (/^(yes|yeah|yep|sure|do it|go ahead|okay|ok)( please)?$/.test(s)) return 'approve';
  if (/^(no|nope|cancel|stop|don't|do not|no thanks|no thank you|never mind|forget it)( please)?$/.test(s)) return 'deny';
  if (/^(decide later|later|not now|wait|hold on)( please)?$/.test(s)) return 'later';
  if (/^(review again|review|show (it|the action) again)$/.test(s)) return 'review';
  if (/^(can|could|would) you (please )?(use|change|replace|save|paste|open|send)\b/.test(s)) return 'change';
  // Questions and uncertainty keep waiting; clear changes need a new proposal.
  if (/^(what|where|why|how|who|which|can|will|does|is|are)\b/.test(s) || /\?$/.test(text.trim())) return 'question';
  if (/^(new (task|request|question)|forget (that|this)|never mind)[\s,:]/.test(s)) return 'new-request';
  if (/^(not sure|i('m| am)? (not sure|unsure)|maybe|hmm)\b/.test(s)) return 'ambiguous';
  if (/\b(instead|rather than)\b/.test(s) || /^(use|change|replace|switch|save|paste|open|send|make|call|rename)\b/.test(s)
    || /^(yes|yeah|okay|ok|sure|no)[ ,]+.*\b(but|and|open|paste|save|send|delete|use|change)\b/.test(s)) return 'change';
  return 'ambiguous';
}
interface Pending { card: ApprovalCard; originalId: string; settle: (decision: ToolDecision) => void; stopTimer(): void; refresh?: () => Promise<string> }
export class ApprovalBroker {
  private pending?: Pending;
  /** The scope chosen with an approval ("this task" or "step by step"), read once by the tool session. */
  private scopes = new Map<string, TaskScope>();
  constructor(private present: (card: ApprovalCard) => void, private decided: (card: ApprovalCard, decision: ToolDecision) => void, private timeoutMs = 0) {}
  get current() { return this.pending?.card; }
  request(toolName: string, summary: string, input: unknown, dryRun: boolean, signal: AbortSignal, refresh?: () => Promise<string>): Promise<ToolDecision> {
    if (this.pending) throw new Error('An approval is already pending');
    if (signal.aborted) return Promise.resolve('denied');
    return new Promise(resolve => {
      const card: ApprovalCard = { approvalId: randomUUID(), toolName, summary, input: structuredClone(input), dryRun, expiresAt: this.timeoutMs ? Date.now() + this.timeoutMs : 0, state: 'waiting' };
      const originalId = card.approvalId;
      const abort = () => settle('denied');
      const settle = (decision: ToolDecision) => {
        if (this.pending?.originalId !== originalId) return;
        const settledCard = this.pending.card;
        clearTimeout(timer); signal.removeEventListener('abort', abort); this.pending = undefined;
        this.decided(settledCard, decision); resolve(decision);
      };
      const timer = this.timeoutMs ? setTimeout(() => settle('timeout'), this.timeoutMs) : undefined;
      this.pending = { card, originalId, settle, stopTimer: () => clearTimeout(timer), refresh }; signal.addEventListener('abort', abort, { once: true }); this.present(card);
    });
  }
  decide(id: string, approved: boolean, scope?: TaskScope) {
    if (!this.pending || this.pending.card.approvalId !== id) return false;
    if (approved && this.pending.card.state !== 'waiting') return false;
    const expired = !!this.pending.card.expiresAt && Date.now() >= this.pending.card.expiresAt;
    if (approved && scope && !expired) this.scopes.set(this.pending.originalId, scope);
    this.pending.settle(expired ? 'timeout' : approved ? 'approved' : 'denied'); return true;
  }
  later(id: string) {
    const pending = this.pending; if (!pending || pending.card.approvalId !== id || pending.card.state === 'reviewing') return false;
    pending.stopTimer(); pending.card = { ...pending.card, approvalId: randomUUID(), expiresAt: 0, state: 'postponed', reviewError: undefined };
    this.present(pending.card); return true;
  }
  async review(id: string) {
    const pending = this.pending; if (!pending || pending.card.approvalId !== id || pending.card.state === 'reviewing') return false;
    pending.stopTimer(); pending.card = { ...pending.card, approvalId: randomUUID(), expiresAt: 0, state: 'reviewing', reviewError: undefined }; this.present(pending.card);
    try {
      const summary = pending.refresh ? await pending.refresh() : pending.card.summary;
      if (this.pending !== pending) return false;
      pending.card = { ...pending.card, approvalId: randomUUID(), summary, state: 'waiting' }; this.present(pending.card); return true;
    } catch {
      if (this.pending !== pending) return false;
      pending.card = { ...pending.card, state: 'postponed', reviewError: 'Couldn’t check this action. Nothing ran. Check its destination, then review again.' }; this.present(pending.card); return false;
    }
  }
  cancel(id: string) { if (this.pending?.originalId === id) this.deny(); }
  deny() { this.pending?.settle('denied'); }
  takeScope(id: string | undefined) { const scope = id ? this.scopes.get(id) : undefined; if (id) this.scopes.delete(id); return scope; }
}
