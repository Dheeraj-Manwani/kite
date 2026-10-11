import { useEffect, useState } from 'react';
import { SailMark } from '../kite/SailMark';
import { useSettings } from '../hooks/useSettings';
import { hotkeyLabel } from '../../shared/release';
import { modeInfo } from '../../shared/permissions';
import type { TaskScope } from '../../shared/agent';
import { approvalAction, approvalRisk } from './approvalAction';
import { ShieldIcon } from '../icons';
import type { ApprovalCard as Card } from '../../shared/types';
/** Planned guide steps, shown as plain text so the user can check the route before approving. */
function guideSteps(input: unknown): string[] {
  const steps = (input as { steps?: unknown } | null)?.steps;
  return Array.isArray(steps) ? steps.map(s => (s as { instruction?: unknown })?.instruction).filter((s): s is string => typeof s === 'string').slice(0, 15) : [];
}
export function ApprovalCard({ card }: { card: Card }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), settings = useSettings();
  const hotkey = settings ? hotkeyLabel(settings.settings.hotkey) : '', risk = approvalRisk(card, settings), mode = settings?.settings.permissions?.mode ?? 'balanced';
  useEffect(() => { setBusy(false); setError(''); }, [card.approvalId]);
  const postponed = card.state === 'postponed', reviewing = card.state === 'reviewing';
  const unavailable = busy || postponed || reviewing;
  const decide = async (approved: boolean, scope?: TaskScope) => {
    setBusy(true);
    try { const result = await window.kite.approveTool(card.approvalId, approved, scope); if (!result.ok) { setBusy(false); setError('This request changed. Review the current card before deciding.'); } }
    catch { setBusy(false); setError('Couldn’t send your decision. Nothing is approved. Try again.'); }
  };
  const manage = async (action: 'later' | 'review') => {
    setBusy(true); setError('');
    try { const result = await window.kite.manageApproval(card.approvalId, action); if (!result.ok) setError('Couldn’t update this request. Nothing ran. Try again.'); }
    catch { setError('Couldn’t update this request. Nothing ran. Try again.'); }
    finally { setBusy(false); if (action === 'later') window.kite.releaseOverlay(); }
  };
  const task = card.toolName === 'do_task', taskInput = card.input as { goal?: string; app?: string };
  return <section className={`approval-card ${risk.sensitive ? 'sensitive' : 'low'}`} aria-label="Confirm action">
    <div className="approval-heading"><SailMark /><p className="approval-summary">{task ? `Start this task in ${taskInput.app}?` : card.summary}</p></div>
    {task && <p className="approval-goal">{taskInput.goal}</p>}
    {risk.flow && <p className="approval-flow"><ShieldIcon />{risk.flow}</p>}
    {card.toolName === 'show_me_how' && <ol className="approval-steps">{guideSteps(card.input).map((step, i) => <li key={i}>{step}</li>)}</ol>}
    {card.dryRun && <small>Preview only. Nothing will run.</small>}
    {card.toolName === 'type_text' && <small>Paste goes only to the window named above. Switching apps or changing that window requires a new request.</small>}
    {task && <small>Start task follows your {modeInfo[mode].label} permissions. Kite works in this app and stops after 15 steps.</small>}
    <div className="approval-actions"><div className="approval-buttons">
      {postponed || reviewing
        ? <button className="primary" disabled={busy || reviewing} onClick={() => { void manage('review'); }}>{reviewing ? 'Checking action…' : 'Review again'}</button>
        : <button className="primary" disabled={unavailable} onClick={() => { void decide(true, task ? 'task' : undefined); }}>{approvalAction(card)}</button>}
      <button className="ghost" disabled={busy} onClick={() => { void decide(false); }}>Cancel</button>
    </div></div>
    <div className="approval-waiting">
      {!postponed && !reviewing && <button className="ghost" disabled={busy} onClick={() => { void manage('later'); }}>Decide later</button>}
      <small>{postponed ? 'Waiting for you. Review checks the action again before you can approve.' : reviewing ? 'Checking the current destination. Nothing is running.' : 'Take your time. Nothing runs until you approve.'}</small>
    </div>
    {task && <details className="approval-options"><summary>Permission options</summary>
      <p>These choices apply to this task.</p>
      <button disabled={unavailable} onClick={() => { void decide(true, 'once'); }}>Start step by step</button>
      <small>Ask before every step.</small>
      {mode !== 'handsOff' && <><button disabled={unavailable} onClick={() => { void decide(true, 'handsOff'); }}>Start hands-off</button>
        <small>Stops asking except before spending above your limit, leaving the site, or running commands.</small></>}
    </details>}
    <small>Ask about this action below, or hold {hotkey || 'your shortcut'} and say “yes”, “no”, or ask a question.</small>
    {(error || card.reviewError) && <p className="approval-error" role="alert">{card.reviewError || error}</p>}
    <details className="approval-details"><summary>Action details</summary>{task && <p>{card.summary}</p>}<code>{card.toolName}</code><pre>{JSON.stringify(card.input, null, 2)}</pre></details>
  </section>;
}
