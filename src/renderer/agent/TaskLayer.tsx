import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { SailMark } from '../kite/SailMark';
import { layoutGuide } from '../../shared/guide';
import type { TaskAction, TaskView } from '../../shared/agent';
import type { ScreenBounds } from '../../shared/types';
import { cursorInput } from '../kite/useKiteLoop';
import { react } from '../voice/runtime';
import { ringPaths } from '../guide/ring';
import { taskRuntime } from './runtime';
import { useKiteScale, useSettings } from '../hooks/useSettings';
import { useViewport } from '../hooks/useViewport';
import { visibleDisplay } from '../../shared/viewport';
const ended = (view: TaskView) => ['done', 'failed', 'stopped'].includes(view.status);
const heading: Partial<Record<TaskView['status'], string>> = { done: 'Done', failed: 'Couldn’t finish', stopped: 'Stopped', paused: 'Paused', approval: 'Your OK', asking: 'Question', waiting: 'Your turn' };
const phaseMark = { done: '✓', active: '●', pending: '○', yours: 'You' } as const;
/**
 * The task card: what Kite is doing, the step budget, confirmations, and a Stop button that is always there.
 * The kite points at each control before it is used, with the same marker ring as guide mode.
 */
export function TaskLayer() {
  const [view, setView] = useState<TaskView | null>(null);
  const [size, setSize] = useState({ width: 320, height: 220 });
  const card = useRef<HTMLElement>(null), previous = useRef<TaskView | null>(null);
  // "Always" and "Never" apply here (the site or app) or everywhere; here first, when there is a place.
  const [everywhere, setEverywhere] = useState(false), [rememberChoice, setRememberChoice] = useState(false);
  const [details, setDetails] = useState(false);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; offset: typeof offset } | null>(null);
  useEffect(() => { setDetails(false); setOffset({ x: 0, y: 0 }); }, [view?.id]);
  useEffect(() => { setRememberChoice(false); }, [view?.job?.remember, view?.step]);
  const askKey = view?.status === 'approval' && view.ask ? `${view.id}:${view.step}:${view.ask.category}` : '';
  useEffect(() => { setEverywhere(false); }, [askKey]);
  // The hands-off marker on the kite (ADR 014): the mode itself, or a job started hands-off.
  const handsOffMode = useSettings()?.settings.permissions?.mode === 'handsOff';
  useEffect(() => { taskRuntime.handsOff = handsOffMode || (!!view && !ended(view) && view.scope === 'handsOff'); }, [handsOffMode, view]);
  useEffect(() => {
    const off = window.kite.onTaskEvent(next => {
      const before = previous.current; previous.current = next;
      if (next && before?.id === next.id && next.status !== before.status) {
        if (next.status === 'approval') react('proposing');
        else if (next.status === 'done') react('success');
        else if (next.status === 'failed') react('tangled');
        else if (next.status === 'stopped' || next.status === 'paused') react('flinch');
        else if (next.status === 'acting') react('approved', 0.5);
      } else if (next && before?.id !== next.id) react('perk');
      setView(next);
    });
    return () => { off(); taskRuntime.anchor = null; taskRuntime.aim = null; taskRuntime.handsOff = false; window.kite.setTaskBounds(null); };
  }, []);
  const geometry = cursorInput.geometry, origin = geometry?.origin ?? { x: 0, y: 0 };
  const local = (r: ScreenBounds) => ({ ...r, x: r.x - origin.x, y: r.y - origin.y });
  const viewport = useViewport();
  const display = visibleDisplay(view?.display ? local(view.display) : geometry ? local(geometry.display) : { x: 0, y: 0, ...viewport }, viewport);
  const target = view?.target && !ended(view) && view.status !== 'paused' ? local(view.target) : null;
  const scale = useKiteScale();
  const layout = useMemo(() => target ? layoutGuide(target, display, { width: 0, height: 0 }, scale) : null,
    [target?.x, target?.y, target?.width, target?.height, display.x, display.y, display.width, display.height, scale]);
  const ring = view && layout && (view.status === 'acting' || view.status === 'approval');
  const paths = useMemo(() => ring && layout ? ringPaths(layout.ring, view.id * 97 + view.step) : [], [ring, layout, view?.id, view?.step]);
  useEffect(() => {
    taskRuntime.anchor = layout?.anchor ?? null; taskRuntime.aim = layout?.aim ?? null;
  }, [layout]);
  // A stable corner; only the user moves it. Clamp when details grow or a display changes.
  const position = {
    x: Math.max(display.x + 8, Math.min(display.x + display.width - size.width - 8, display.x + display.width - size.width - 16 + offset.x)),
    y: Math.max(display.y + 8, Math.min(display.y + display.height - size.height - 8, display.y + 16 + offset.y)),
  };
  useLayoutEffect(() => {
    const element = card.current;
    if (!view || !element) { window.kite.setTaskBounds(null); return; }
    const width = element.offsetWidth, height = element.offsetHeight;
    if (Math.abs(width - size.width) > 2 || Math.abs(height - size.height) > 2) { setSize({ width, height }); return; }
    window.kite.setTaskBounds({ x: position.x, y: position.y, width, height });
  });
  if (!view) return null;
  const control = (action: TaskAction) => window.kite.taskControl(action);
  const finished = ended(view);
  return <div className="task-layer">
    {ring && <svg className="guide-ring" key={`${view.id}:${view.step}`} aria-hidden="true">
      {paths.map((d, i) => <path key={i} d={d} pathLength={1} className={`pass-${i}`} />)}
    </svg>}
    <section ref={card} className={`task-card ${view.status}`} aria-label="Kite is doing a task" style={{ transform: `translate(${position.x}px, ${position.y}px)`, maxHeight: display.height - 32, width: Math.min(320, display.width - 32) }}>
      <header><SailMark /><strong tabIndex={0} role="button" aria-label="Move task card; use arrow keys or drag" className="task-drag" onKeyDown={event => {
        const delta = { ArrowLeft: [-24, 0], ArrowRight: [24, 0], ArrowUp: [0, -24], ArrowDown: [0, 24] }[event.key];
        if (delta) { event.preventDefault(); setOffset(old => ({ x: old.x + delta[0], y: old.y + delta[1] })); }
      }} onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); drag.current = { x: event.clientX, y: event.clientY, offset }; }} onPointerMove={event => {
        if (drag.current) setOffset({ x: drag.current.offset.x + event.clientX - drag.current.x, y: drag.current.offset.y + event.clientY - drag.current.y });
      }} onPointerUp={() => { drag.current = null; }} onLostPointerCapture={() => { drag.current = null; }}>{heading[view.status] ?? 'Doing it'} · {view.app}</strong>
        {view.scope === 'handsOff' && !finished && <span className="tag task-handsoff">Hands-off</span>}
        <button className="ghost task-details-toggle" aria-expanded={details} onClick={() => setDetails(!details)}>Details</button></header>
      <p className="task-goal" title={view.goal}>{view.goal}</p>
      {details && view.job && <ol className="job-phases" aria-label="Job steps">{view.job.phases.map(p =>
        <li key={p.id} className={p.state} aria-current={p.state === 'active' ? 'step' : undefined}>
          <span className="job-mark" aria-hidden="true">{phaseMark[p.state]}</span>{p.title}{p.state === 'yours' && <span className="sr-only"> (you do this)</span>}</li>)}</ol>}
      {view.action && <p className="task-action"><span>{view.status === 'approval' ? 'Next' : 'Now'}</span>{view.action}</p>}
      {view.message && <p className="task-message" role="status" aria-live="polite">{view.message}</p>}
      {view.status === 'asking' && view.job?.choices && <div className="task-choices" role="group" aria-label={view.message}>
        {view.job.choices.map((option, i) => <button key={i} onClick={() => window.kite.taskChoose(i, rememberChoice)}>
          <span className="choice-number">{i + 1}</span><span><strong>{option.label}</strong>{option.detail && <small>{option.detail}</small>}</span></button>)}
        {view.job.remember ? <label className="choice-remember"><input type="checkbox" checked={rememberChoice} onChange={e => setRememberChoice(e.target.checked)} />{view.job.remember}</label>
          : <button className="choice-none" onClick={() => window.kite.taskChoose(-1)}>None of these</button>}
      </div>}
      {view.status === 'approval' && view.job?.order && <dl className="task-order" aria-label="The order, as the page shows it">
        {view.job.order.total && <><dt>Total</dt><dd>{view.job.order.total}</dd></>}
        {view.job.order.address && <><dt>Deliver to</dt><dd>{view.job.order.address}</dd></>}
        {view.job.order.payment && <><dt>Payment</dt><dd>{view.job.order.payment}</dd></>}
        {view.job.order.delivery && <><dt>Delivery</dt><dd>{view.job.order.delivery}</dd></>}
      </dl>}
      {view.status === 'approval' && <div className="task-approval">
        <button className="primary" onClick={() => control('allow')}>{view.job?.order ? 'Place order' : view.action && view.action.length <= 40 ? view.action : 'Allow this step'}</button>
        <button onClick={() => control('skip')}>Skip step</button>
      </div>}
      {view.status === 'approval' && ((view.scope === 'once' && !view.risk) || view.ask) && <details className="task-permission-options" key={`${view.id}:${view.step}:${askKey}`}><summary>Permission options</summary>
        {view.scope === 'once' && !view.risk && <><button onClick={() => control('allowAll')}>Allow the rest of this task</button><small>Your normal permission rules still apply.</small></>}
      {view.ask && <div className="task-remember" role="group" aria-label={`Remember for “${view.ask.label}” steps`}>
        <span className="task-remember-label">{view.ask.label}</span>
        {view.ask.place && <select aria-label="Where to remember it" value={everywhere ? 'everywhere' : 'here'} onChange={e => setEverywhere(e.target.value === 'everywhere')}>
          <option value="here">on {view.ask.place}</option><option value="everywhere">everywhere</option></select>}
        {view.ask.always && <button onClick={() => control(everywhere || !view.ask?.place ? 'alwaysEverywhere' : 'always')}>Always</button>}
        <button onClick={() => control(everywhere || !view.ask?.place ? 'neverEverywhere' : 'never')}>Never</button>
      </div>}</details>}
      {details && <div className="task-details"><small>Up to {view.budget} actions · {view.step} used. This is a safety limit, not a completion estimate.</small>{view.log.length > 0 && <ol className="task-log">{view.log.map((entry, i) => <li key={i} className={entry.ok ? 'ok' : 'bad'}>{entry.text}</li>)}</ol>}</div>}
      {!finished && <div className="task-actions">
        {view.status === 'waiting' ? <button className="primary" onClick={() => control('resume')}>I’ve paid</button>
          : <button title={view.status === 'paused' ? 'Take a fresh look and continue this task' : 'Wait now; keep this task so you can resume'} onClick={() => control(view.status === 'paused' ? 'resume' : 'pause')}>{view.status === 'paused' ? 'Resume task' : 'Pause task'}</button>}
        <button className="task-stop danger" title="End this task. Completed changes stay in the app." onClick={() => control('stop')}>Stop task</button>
      </div>}
      {!finished && <small className="task-hint">{view.status === 'waiting' ? 'Go ahead and pay: I’m watching the page and will tell you when the order is confirmed.'
        : view.status === 'paused' ? 'Paused. Resume takes a fresh look before continuing. Stop ends the task; completed changes stay in the app.'
        : 'Mouse or keyboard use pauses this task. Esc stops it.'}</small>}
    </section>
  </div>;
}
