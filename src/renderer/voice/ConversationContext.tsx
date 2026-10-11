import { useEffect, useRef, useState } from 'react';
import type { ModelSelection, SettingsSnapshot } from '../../shared/types';
import { targetKey, type ReplyChoice, type ReplyTarget, type ReplyTargets } from '../../shared/replyTarget';
import { modelLabel } from '../hooks/useSettings';
import { requestControlFocus } from './controlFocus';

const initial: ReplyTargets = { selected: { kind: 'conversation' }, choices: [{ target: { kind: 'conversation' }, label: 'This conversation', detail: 'Ask Kite a question' }] };
export function useReplyTargets() {
  const [targets, setTargets] = useState(initial), generation = useRef(0);
  useEffect(() => {
    let alive = true;
    const refresh = () => { const request = ++generation.current; void window.kite.replyTargets().then(value => { if (alive && request === generation.current && value) setTargets(value); }).catch((): void => undefined); };
    refresh();
    const off = [window.kite.onReplyTargetsChanged(value => { generation.current++; if (alive) setTargets(value); }), window.kite.onGuideEvent(refresh), window.kite.onBoardEvent(refresh), window.kite.onTaskEvent(refresh), window.kite.onBackgroundChanged(refresh)];
    return () => { alive = false; generation.current++; off.forEach(stop => stop()); };
  }, []);
  return targets;
}

export function ChatModelMenu({ snapshot }: { snapshot: SettingsSnapshot | null }) {
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(''), [failed, setFailed] = useState(false);
  if (!snapshot) return null;
  const models = snapshot.models.filter(model => snapshot.keys[model.provider]);
  const current = snapshot.settings.model;
  const key = (model: ModelSelection) => JSON.stringify([model.provider, model.id]);
  return <div className="conversation-model">
    <label><span className="sr-only">Chat model</span><select aria-label="Chat model" value={key(current)} disabled={busy || !models.length}
      onPointerDown={event => requestControlFocus(event.currentTarget)} onChange={event => {
        const model = models.find(item => key(item) === event.target.value); if (!model) return;
        setBusy(true); setNotice(''); setFailed(false);
        void window.kite.selectChatModel({ provider: model.provider, id: model.id }).then(result => { setFailed(!result.ok); setNotice(result.ok ? `${model.label} will answer your next question.` : result.error ?? 'Couldn’t change the model.'); }).catch(() => { setFailed(true); setNotice('Couldn’t change the model.'); }).finally(() => setBusy(false));
      }}>
      {!models.some(model => key(model) === key(current)) && <option value={key(current)}>{modelLabel(snapshot)} · {snapshot.keys[current.provider] ? 'Custom model' : 'Set up provider'}</option>}
      {models.map(model => <option key={key(model)} value={key(model)}>{model.label}</option>)}
    </select></label>
    {notice && <small className={failed ? undefined : 'sr-only'} role="status">{notice}</small>}
  </div>;
}

export function ReplyTargetPicker({ targets, disabled, choose }: { targets: ReplyTargets; disabled: boolean; choose(target: ReplyTarget): void }) {
  const selected = targets.selected, choice = selected && targets.choices.find(item => targetKey(item.target) === targetKey(selected));
  const stale = !!selected && (!choice || (selected.kind === 'board' && !!selected.selection?.length && selected.revision && choice.target.kind === 'board' && choice.target.revision && selected.revision !== choice.target.revision));
  return <div className="reply-target">
    <label htmlFor="reply-target">Reply to</label><select id="reply-target" value={selected && !stale ? targetKey(selected) : ''} disabled={disabled}
      onPointerDown={event => requestControlFocus(event.currentTarget)} onChange={event => { const item = targets.choices.find(item => targetKey(item.target) === event.target.value); if (item) choose(item.target); }}>
      {(!selected || stale) && <option value="" disabled>{stale ? 'Item changed · choose again' : 'Choose an item…'}</option>}
      {targets.choices.map(item => <option key={targetKey(item.target)} value={targetKey(item.target)}>{item.label}</option>)}
    </select>
    {!stale && selected?.kind === 'board' && !!selected.selection?.length && <small>{selected.selection.length} selected board {selected.selection.length === 1 ? 'item' : 'items'} stay attached to this reply.</small>}
    {(!selected || stale) && <small role="status">Choose where this reply should go. Your draft stays here.</small>}
    {selected?.kind === 'background' && <small>Ask about status, saving, or file size. Use the task card to approve or change work.</small>}
  </div>;
}

export function useConversationItems(targets: ReplyTargets, conversation: string) {
  const cache = useRef(new Map<string, Map<string, ReplyChoice>>());
  const items = cache.current.get(conversation) ?? new Map<string, ReplyChoice>();
  for (const item of targets.choices.filter(item => ['guide', 'board', 'task'].includes(item.target.kind))) items.set(item.savedId ? `saved:${item.savedId}` : targetKey(item.target), item);
  while (items.size > 20) items.delete(items.keys().next().value);
  cache.current.set(conversation, items);
  while (cache.current.size > 30) cache.current.delete(cache.current.keys().next().value);
  return { items: [...items.values()], clear: () => cache.current.clear() };
}

export function ConversationItems({ items, targets, busy, open, ask, resume, reopen }: { items: ReplyChoice[]; targets: ReplyTargets; busy: boolean; open(): void; ask(target: ReplyTarget): void; resume(target: ReplyTarget): void; reopen(id: string): void }) {
  if (!items.length) return null;
  return <div className="conversation-items" aria-label="Guides, whiteboards and tasks in this conversation" onPointerDown={event => {
    const control = (event.target as HTMLElement).closest<HTMLElement>('button'); if (control) requestControlFocus(control);
  }}>{items.map(item => { const live = targets.choices.some(choice => targetKey(choice.target) === targetKey(item.target)); return <section key={targetKey(item.target)} className="conversation-item">
    <strong>{item.label}</strong><p>{live ? item.detail : `Closed · Last seen: ${item.detail}`}</p><div>
      {live ? <button className="ghost" onClick={open}>Open</button> : item.savedId && <button className="ghost" disabled={busy} onClick={() => reopen(item.savedId)}>Open saved board</button>}
      {live && item.resumable && <button className="ghost" disabled={busy} onClick={() => resume(item.target)}>Resume</button>}
      {live && <button className="ghost" disabled={busy} onClick={() => ask(item.target)}>Ask about this</button>}
    </div>
    {!live && !item.savedId && <small>This item has ended. Its last position stays here for reference.</small>}
  </section>; })}</div>;
}
