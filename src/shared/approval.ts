import type { ApprovalCard } from './types';

/** Uses only the reviewed card: no app inspection, model call, or tool execution. */
export function explainApproval(card: ApprovalCard, question: string): string {
  const input = card.input as Record<string, unknown> | null;
  const app = typeof input?.app === 'string' ? input.app : undefined;
  if (/\b(where|destination|which (app|window|folder))\b/i.test(question)) {
    if (card.toolName === 'create_note') return 'The note goes in Documents → Kite Notes. Kite chooses an unused filename so it does not overwrite another note.';
    if (card.toolName === 'write_clipboard') return 'This replaces the clipboard on this computer. It does not paste into an app.';
    if (app) return `The destination is ${app}. ${card.summary}`;
    return `The reviewed destination is described here: ${card.summary}`;
  }
  if (/\b(why|permission|approve|approval)\b/i.test(question)) return `Kite is waiting for your permission before this action: ${card.summary} Asking a question does not approve it.`;
  if (/\b(what|how|will|can|does|is|are|who|which)\b/i.test(question)) return `Here is what this request includes: ${card.summary} The full inputs are under Action details. Kite has not checked anything beyond this request; if you want a change, describe it and review the new action.`;
  return 'This action is still waiting. Choose the action button to approve, Cancel to decline, or tell Kite what to change. A reply such as “yes, but…” does not approve the original action.';
}
