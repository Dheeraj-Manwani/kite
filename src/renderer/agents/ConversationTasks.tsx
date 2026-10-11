import { useCallback, useEffect, useRef, useState } from 'react';
import { finishedRun, statusLabels, type BackgroundResult, type BackgroundSnapshot } from '../../shared/background';
import type { MailConnectionState } from '../../shared/mail';
import { RunComposer, RunRequest } from './TaskForms';
import { RunArtifacts } from './RunArtifacts';
import { requestControlFocus } from '../voice/controlFocus';

export function ConversationTasks({ ids, creating, closeForm, attach, ask }: { ids: string[]; creating: boolean; closeForm(): void; attach(id: string): void; ask?(id: string): void }) {
  const [snapshot, setSnapshot] = useState<BackgroundSnapshot | null>(null), [mail, setMail] = useState<MailConnectionState | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const epoch = useRef(0), pending = useRef(false);
  const refresh = useCallback(async () => {
    const generation = ++epoch.current;
    try {
      const [next, accounts] = await Promise.all([window.kite.backgroundSnapshot(), window.kite.mailState()]);
      if (generation === epoch.current) { setSnapshot(next); setMail(accounts); }
    } catch { if (generation === epoch.current) setError('Tasks could not load. Your work stays saved in the task library.'); }
  }, []);
  useEffect(() => {
    void refresh(); const off = window.kite.onBackgroundChanged(() => { void refresh(); });
    return () => { off(); epoch.current++; };
  }, [refresh]);
  const perform = async (action: () => Promise<BackgroundResult>) => {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError('');
    try { const result = await action(); if (!result.ok) setError(result.error ?? 'Couldn’t finish. Try again.'); await refresh(); return result; }
    catch { setError('Couldn’t finish. Your input stays here so you can try again.'); }
    finally { pending.current = false; setBusy(false); }
  };
  if (!creating && !ids.length) return null;
  return <div className="conversation-tasks agents-view" aria-label="Tasks in this conversation" onPointerDown={event => {
    const control = (event.target as HTMLElement).closest<HTMLElement>('input, textarea, select, button, summary');
    if (control) requestControlFocus(control);
  }}>
    {error && <p role="alert" className="agents-error">{error}</p>}
    {creating && <RunComposer mailState={mail} agents={snapshot?.agents ?? []} busy={busy || !snapshot} onClose={closeForm} onError={setError} onStart={async input => {
      const result = await perform(() => window.kite.startBackgroundRun(input));
      if (result?.ok && result.runId) { attach(result.runId); closeForm(); }
      return result;
    }} />}
    {ids.map(id => {
      const run = snapshot?.runs.find(r => r.id === id);
      if (!run) return <section className="conversation-task" key={id}><p>{snapshot ? 'This task is no longer available here.' : 'Loading task…'}</p><button onClick={() => window.kite.openView('agents', id)}>Open task</button></section>;
      const ended = finishedRun(run.status);
      return <section className="conversation-task" key={id} aria-label={`Task: ${run.title}`}>
        <header><strong>{run.title}</strong><span className="agents-status" data-status={run.status}>{run.status === 'succeeded' ? 'Ready' : statusLabels[run.status]}</span></header>
        <p role="status">{run.message}</p>
        <RunArtifacts run={run} busy={busy} perform={perform} />
        {run.status === 'waiting_user' && run.request && !run.request.kind.startsWith('application_') && run.request.kind !== 'mail_access' && <RunRequest key={run.request.id} mailState={mail} run={run} busy={busy} onAnswer={input => perform(() => window.kite.answerBackgroundRun(input))} />}
        {run.status === 'waiting_user' && (run.request?.kind.startsWith('application_') || run.request?.kind === 'mail_access') && <p>Open this task to {run.request.kind === 'mail_access' ? 'reconnect its mail account' : 'review the application and continue'}.</p>}
        {['career_scout', 'inbox_briefing'].includes(run.workflow) && ended && <p>{run.workflow === 'career_scout' ? 'Open task to read the saved shortlist.' : 'Open task to read your saved briefing.'}</p>}
        <div className="agents-actions">
          {!ended && <><button disabled={busy} onClick={() => { void perform(() => window.kite.controlBackgroundRun({ runId: id, expectedRevision: run.revision, action: run.status === 'paused' ? 'resume' : 'pause' })); }}>{run.status === 'paused' ? 'Resume' : 'Pause'}</button>
            <button className="danger" disabled={busy} title="End this task. Files already saved stay available." onClick={() => { void perform(() => window.kite.controlBackgroundRun({ runId: id, expectedRevision: run.revision, action: 'cancel' })); }}>Stop</button></>}
          <button onClick={() => window.kite.openView('agents', id)}>Open task</button>
          {ask && <button onClick={() => ask(id)}>Ask about status or file size</button>}
        </div>
        {!ended && <small>You can close this panel. Accepted work continues while Kite is running.</small>}
      </section>;
    })}
  </div>;
}
