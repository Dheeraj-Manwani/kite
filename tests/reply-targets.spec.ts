import { expect, it, vi } from 'vitest';
import { ReplyRouter } from '../src/main/voice/replyTargets';
import { parseReplyTarget, type ReplyChoice, type ReplyTarget } from '../src/shared/replyTarget';
import { taskReply } from '../src/shared/taskReply';
import type { BackgroundRun } from '../src/shared/background';

const chat: ReplyChoice = { target: { kind: 'conversation' }, label: 'This conversation', detail: '' };
const guide: ReplyChoice = { target: { kind: 'guide', id: 1 }, label: 'Guide: Insert a picture', detail: 'Step 2' };
const board: ReplyChoice = { target: { kind: 'board', id: 2 }, label: 'Whiteboard: Lift', detail: 'Part 3' };
function fixture() {
  let choices = [chat, guide, board];
  const command = vi.fn<(target: ReplyTarget, text: string) => string | undefined>(() => 'Resumed'), pause = vi.fn();
  const router = new ReplyRouter({ choices: () => choices, command, pause, valid: target => choices.some(c => JSON.stringify(c.target) === JSON.stringify(target)), context: target => target.kind });
  return { router, command, pause, replace: (next: ReplyChoice[]) => { choices = next; } };
}
it('ambiguous replies do not command any session; an explicit conversation never controls a guide or board', () => {
  const f = fixture();
  expect(f.router.resolve()).toEqual(chat.target); expect(f.router.command('continue')).toMatch(/Choose This conversation/); expect(f.command).not.toHaveBeenCalled();
  expect(f.router.issue('What is the capital of France?', chat.target)).toBeUndefined();
  f.router.select(chat.target); expect(f.router.command('continue', f.router.resolve())).toBeUndefined(); expect(f.command).not.toHaveBeenCalled();
});
it('one active item can be inferred, while finished items do not capture an ordinary reply', () => {
  const f = fixture(); f.replace([chat, guide, { ...board, active: false }]); expect(f.router.resolve()).toEqual(guide.target);
  f.replace([chat, { ...guide, active: false }, { ...board, active: false }]); expect(f.router.resolve()).toEqual(chat.target);
});
it('a selected session closing never sends the reply to its replacement', () => {
  const f = fixture(); f.router.select(guide.target); f.replace([chat, { ...guide, target: { kind: 'guide', id: 3 } }]);
  expect(f.router.command('continue', f.router.resolve())).toMatch(/changed or closed/); expect(f.command).not.toHaveBeenCalled(); expect(f.router.snapshot().selected).toEqual(guide.target);
});
it('only the chosen item receives a command or a pause for explanation', () => {
  const f = fixture(); f.router.select(board.target); const target = f.router.resolve(); f.router.command('continue', target); f.router.prepare(target);
  expect(f.command).toHaveBeenCalledWith(board.target, 'continue'); expect(f.pause).toHaveBeenCalledWith(board.target); expect(f.router.context(target)).toBe('board');
  f.router.reset(); expect(f.router.resolve()).toEqual(chat.target);
});
it('rejects forged targets and bounds board selection data', () => {
  for (const target of [{ kind: 'guide', id: -1 }, { kind: 'board', id: 2, selection: ['a\n'] }, { kind: 'board', id: 2, selection: Array(9).fill('a') }, { kind: 'task', id: 1, selection: [] }, { kind: 'conversation', id: 2 }, { kind: 'background', id: '../secret' }, { kind: 'conversation', extra: true }]) expect(parseReplyTarget(target)).toBeUndefined();
  expect(parseReplyTarget({ kind: 'board', id: 2, revision: '3', selection: ['sail'] })).toEqual({ kind: 'board', id: 2, revision: '3', selection: ['sail'] });
});
it('task explanations use output metadata, report missed size targets, and cannot approve or inspect file contents', () => {
  const run = { title: 'Optimize notes', status: 'succeeded', message: 'Saved output.', artifacts: [{ name: 'notes.pdf', bytes: 1500, optimization: { savedBytes: 500, targetBytes: 1000, targetMet: false } }] } as BackgroundRun;
  expect(taskReply(run, 'Why is this still large?')).toMatch(/1,500 bytes.*500 bytes.*1,000 bytes; not reached/s);
  expect(taskReply(run, 'Read the file')).toMatch(/cannot answer questions about the file’s contents/);
  expect(taskReply({ ...run, status: 'waiting_user', request: { message: 'Approve this conversion.' } } as BackgroundRun, 'yes')).toMatch(/does not approve/);
});
