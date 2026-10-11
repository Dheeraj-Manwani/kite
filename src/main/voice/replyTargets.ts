import { targetKey, type ReplyChoice, type ReplyTarget, type ReplyTargets } from '../../shared/replyTarget';

export interface ReplyPorts {
  choices(): ReplyChoice[];
  valid(target: ReplyTarget): boolean;
  command(target: ReplyTarget, text: string): string | undefined;
  context(target: ReplyTarget): string | undefined;
  pause(target: ReplyTarget): void;
}
/** Chooses before dispatching. An ambiguous command never tries several sessions in order. */
export class ReplyRouter {
  selected: ReplyTarget | null = null;
  constructor(private ports: ReplyPorts) {}
  snapshot(): ReplyTargets { return { selected: this.resolve() ?? null, choices: this.ports.choices() }; }
  select(target: ReplyTarget) { if (!this.ports.valid(target)) return false; this.selected = target; return true; }
  reset() { this.selected = null; }
  resolve(explicit?: ReplyTarget): ReplyTarget | undefined {
    if (explicit) return explicit;
    if (this.selected) return this.selected;
    const choices = this.ports.choices().filter(c => !['conversation', 'background'].includes(c.target.kind) && c.active !== false);
    return choices.length === 1 ? choices[0].target : { kind: 'conversation' };
  }
  issue(text: string, target = this.resolve()) {
    if (!target || !this.ports.valid(target)) return 'That item changed or closed. Your message did not affect another item. Choose a current reply target and try again.';
    const ambiguous = /^(continue|resume|try again|again|why|why this|why this step|what about this|do it|yes|no|stop|cancel|pause|wait|back|next|explain this|read this)[.!?]*$/i.test(text.trim());
    const active = this.ports.choices().filter(c => c.target.kind !== 'conversation' && c.active !== false);
    if (target.kind === 'conversation' && !this.selected && active.length > 1 && ambiguous) return 'Which item is this reply for? Choose This conversation or a named item beside “Reply to”, then send your question again.';
  }
  command(text: string, target?: ReplyTarget) {
    const issue = this.issue(text, target); if (issue) return issue;
    target ??= this.resolve();
    return target.kind === 'conversation' ? undefined : this.ports.command(target, text);
  }
  prepare(target?: ReplyTarget) { if (target && this.ports.valid(target)) this.ports.pause(target); }
  context(target?: ReplyTarget) { return target && this.ports.valid(target) ? this.ports.context(target) : undefined; }
  label(target: ReplyTarget) { return this.ports.choices().find(c => targetKey(c.target) === targetKey(target))?.label; }
}
