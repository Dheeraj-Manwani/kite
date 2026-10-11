import { useCallback, useEffect, useRef, useState } from 'react';
import { finishedRun, statusLabels, workflowLabels, type BackgroundWorkflow, type AgentDraft, type BackgroundAgent, type BackgroundDetail, type BackgroundHealth, type BackgroundResult, type BackgroundRun, type BackgroundSnapshot } from '../../shared/background';
import { useTaskDraft } from './useTaskDraft';
import { RunComposer, RunRequest } from './TaskForms';
import { RunArtifacts } from './RunArtifacts';
import { ScheduleControls } from './ScheduleControls';
import { SailMark } from '../kite/SailMark';
import type { MailConnectionState } from '../../shared/mail';
import { CareerFields, defaultCareer, validCareer, ShortlistView, ApplicationView, ApplicationInput, ApplicationActions } from './CareerControls';
import { MailAccounts, MailOptionsFields, BriefingView, defaultMail, validMail } from './MailControls';

export type Filter = 'active' | 'needs' | 'completed' | 'agents' | 'schedules';
const bytes = (n: number) => n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`;
const matches = (r: BackgroundRun, f: Filter) => f === 'needs' ? r.status === 'waiting_user' : f === 'completed' ? finishedRun(r.status) : !finishedRun(r.status);
const target = (mb: string) => mb ? Math.round(Number(mb) * 1024 * 1024) : undefined;

export default function AgentsView({ initialFilter = 'active', runId }: { initialFilter?: Filter; runId?: string }) {
  const [mailState, setMailState] = useState<MailConnectionState | null>(null);
  const [snapshot, setSnapshot] = useState<BackgroundSnapshot | null>(null), [health, setHealth] = useState<BackgroundHealth | null>(null);
  const [selected, setSelected] = useState<string | null>(runId ?? null), [detail, setDetail] = useState<BackgroundDetail | null>(null), [filter, setFilter] = useState<Filter>(initialFilter);
  const [create, setCreate] = useState(false), [editing, setEditing] = useState<BackgroundAgent | 'new' | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => { if (runId) { selectedRef.current = runId; setSelected(runId); setFilter('active'); } else setFilter(initialFilter); }, [runId, initialFilter]);
  const selectedRef = useRef(selected), epoch = useRef(0), routed = useRef<string | null>(null); selectedRef.current = selected;
  const refresh = useCallback(async () => {
    const generation = ++epoch.current;
    try {
      const [next, mail] = await Promise.all([window.kite.backgroundSnapshot(), window.kite.mailState()]);
      const id = selectedRef.current;
      const nextDetail = id ? await window.kite.backgroundDetail(id) : null;
      if (generation !== epoch.current) return;
      setSnapshot(next); setDetail(nextDetail); setMailState(mail);
      if (nextDetail && id === runId && routed.current !== id) { routed.current = id; setFilter(finishedRun(nextDetail.run.status) ? 'completed' : 'active'); }
      if (!next) setError('Tasks could not load. Restart Kite and try again.');
    } catch { if (generation === epoch.current) setError('Tasks are unavailable. Restart Kite and try again.'); }
  }, [runId]);
  useEffect(() => { void refresh(); void window.kite.backgroundHealth().then(setHealth).catch((): void => undefined); const off = window.kite.onBackgroundChanged(() => { void refresh(); }); return () => { off(); epoch.current++; }; }, [refresh]);
  useEffect(() => { void refresh(); }, [selected, refresh]);
  const perform = async (action: () => Promise<BackgroundResult>) => {
    if (busy) return; setBusy(true); setError('');
    try {
      const result = await action(); if (!result.ok) setError(result.error ?? 'The action could not finish.');
      if (result.runId) { setSelected(result.runId); selectedRef.current = result.runId; setFilter('active'); }
      await refresh(); return result;
    } catch { setError('The action could not finish. Please try again.'); }
    finally { setBusy(false); }
  };
  const counts = { active: snapshot?.runs.filter(r => !finishedRun(r.status)).length ?? 0, needs: snapshot?.runs.filter(r => r.status === 'waiting_user').length ?? 0 };
  const run = detail?.run;
  return <main className="agents-view">
    <header className="agents-heading"><div><h1>Tasks</h1><p>Hand off a task. Keep working while Kite takes care of it.</p></div><button className="primary" onClick={() => { setCreate(true); setEditing(null); }} disabled={!snapshot}>New task</button></header>
    {snapshot?.paused && <p className="agents-banner" role="status">Kite is paused. Your tasks are saved and will continue when Kite resumes.</p>}
    {error && <p className="agents-error" role="alert">{error}</p>}
    <div className="agents-tabs" aria-label="Task views">{([['active', `Active (${counts.active})`], ['needs', `Needs you (${counts.needs})`], ['completed', 'Completed'], ['agents', 'Helpers'], ['schedules', 'Schedules']] as const).map(([id, label]) => <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>)}</div>
    {create && <RunComposer mailState={mailState} agents={snapshot?.agents ?? []} busy={busy} onClose={() => setCreate(false)} onStart={async input => { const result = await perform(() => window.kite.startBackgroundRun(input)); if (result?.ok) setCreate(false); return result; }} onError={setError} />}
    {filter === 'schedules' ? <ScheduleControls accounts={mailState?.accounts ?? []} agents={snapshot?.agents ?? []} schedules={snapshot?.schedules ?? []} busy={busy} perform={perform} error={setError} select={id => { setSelected(id); setFilter('completed'); }} /> : filter === 'agents' ? <section className="agents-library">
      <div className="agents-section-title"><h2>Reusable helpers</h2><button onClick={() => setEditing('new')}>Create helper</button></div>
      <p>Choose a name, save its brief, and select a document task or Gmail search. Each task keeps the version it started with.</p>
      {editing && <AgentEditor mailState={mailState} key={editing === 'new' ? 'new' : editing.id} agent={editing === 'new' ? null : editing} busy={busy} onClose={() => setEditing(null)} onSave={async input => { const result = await perform(() => window.kite.saveBackgroundAgent(input)); if (result?.ok) setEditing(null); return result; }} />}
      {snapshot?.agents.length ? snapshot.agents.map(agent => <article className="agents-saved" key={agent.id}><SailMark size={22} /><div><h3>{agent.name}</h3><p>{agent.instructions || 'A reusable task helper.'}</p><small>{workflowLabels[agent.workflow]} · {agent.workflow === 'inbox_briefing' ? agent.mail?.query : agent.workflow === 'pdf_optimize' ? agent.targetBytes ? `target ${bytes(agent.targetBytes)}` : 'no size target' : `${agent.style} layout`} · revision {agent.revision}</small></div><button onClick={() => { setEditing(agent); }}>Edit</button><button className="ghost" disabled={busy} onClick={() => { void perform(() => window.kite.archiveBackgroundAgent(agent.id, agent.revision)); }}>Archive</button></article>) : <p className="agents-empty">Save your first helper to reuse its task settings.</p>}
    </section> : <div className="agents-layout">
      <section className="agents-list" aria-label="Tasks">{snapshot?.runs.filter(r => matches(r, filter)).length ? snapshot.runs.filter(r => matches(r, filter)).map(r => <button className={`agents-run-item${r.id === selected ? ' selected' : ''}`} key={r.id} aria-pressed={r.id === selected} onClick={() => { setSelected(r.id); setError(''); }}><strong>{r.title}</strong><span>{r.agentName} · {statusLabels[r.status]}</span><small>{r.total ? `${r.completed} of ${r.total} ${['inbox_briefing','career_scout','job_application'].includes(r.workflow) ? 'outputs' : 'PDFs'}` : 'Waiting for input'} · On this PC</small></button>) : <div className="agents-empty"><SailMark size={36} /><p>{filter === 'needs' ? 'No tasks need your input.' : filter === 'completed' ? 'Finished tasks and their files will appear here.' : 'Start a document task, Inbox Briefing or Career Scout. Results are saved here while you keep working.'}</p></div>}</section>
      <section className="agents-detail" aria-label="Selected task">{run ? <>
        <header><span className="agents-status" data-status={run.status}>{statusLabels[run.status]}</span><h2>{run.title}</h2><p>{run.agentName} · {workflowLabels[run.workflow ?? 'text_pdf']} · On this PC</p></header>
        <p role="status">{run.message}</p>
        {run.schedule && <p>Scheduled for {new Date(run.schedule.at).toLocaleString()}{run.unchanged ? ' · No changes; no new files or notification.' : ''}</p>}
        <RunArtifacts run={run} busy={busy} perform={perform} />
        <div className="agents-actions">{!finishedRun(run.status) ? <>
          <button disabled={busy} onClick={() => { void perform(() => window.kite.controlBackgroundRun({ runId: run.id, expectedRevision: run.revision, action: run.status === 'paused' ? 'resume' : 'pause' })); }}>{run.status === 'paused' ? 'Resume' : 'Pause'}</button>
          <button className="danger" disabled={busy} onClick={() => { void perform(() => window.kite.controlBackgroundRun({ runId: run.id, expectedRevision: run.revision, action: 'cancel' })); }}>Stop task</button>
        </> : run.workflow !== 'job_application' && <button disabled={busy} onClick={() => { void perform(() => window.kite.controlBackgroundRun({ runId: run.id, expectedRevision: run.revision, action: 'retry' })); }}>Run again</button>}</div>
        {detail.application && <ApplicationView application={detail.application} run={run} />}
        {run.status === 'waiting_user' && run.request?.kind === 'application_input' && <ApplicationInput key={run.request.id} run={run} busy={busy} error={setError} answer={async input => { await perform(() => window.kite.answerBackgroundRun(input)); }} />}
        {run.status === 'waiting_user' && ['application_review','application_takeover'].includes(run.request?.kind) && <section className="agents-request"><p>{run.request.message}</p><ApplicationActions run={run} busy={busy} uncertain={!!detail.application?.mutation} browser={action => perform(() => window.kite.applicationBrowser({runId:run.id,revision:run.revision,action}))} finish={() => { void perform(() => window.kite.answerBackgroundRun({runId:run.id,expectedRevision:run.revision,requestId:run.request.id,approved:false})); }} />{run.request.kind==='application_review' && <button disabled={busy} onClick={() => { void perform(() => window.kite.answerBackgroundRun({runId:run.id,expectedRevision:run.revision,requestId:run.request.id,approved:true})); }}>Approve application preparation</button>}</section>}
        {run.status === 'waiting_user' && run.request && !['application_input','application_review','application_takeover'].includes(run.request.kind) && <RunRequest mailState={mailState} key={run.request.id} run={run} busy={busy} onAnswer={async answer => { await perform(() => window.kite.answerBackgroundRun(answer)); }} />}
        {detail.shortlist && <ShortlistView list={detail.shortlist} run={run} busy={busy} prepare={input => { void perform(() => window.kite.prepareCareerJob(input)); }} />}
        {detail.briefing && <BriefingView briefing={detail.briefing} runId={run.id} onOpen={(runId, messageId) => { void perform(() => window.kite.openMailSource({ runId, messageId })); }} />}
        {detail.briefing && run.status==='succeeded' && <button disabled={busy} onClick={()=>{void perform(()=>window.kite.scoutMailBriefing({runId:run.id,revision:run.revision}));}}>Scout jobs from this briefing</button>}
        <details className="agents-details"><summary>Details</summary>
        {run.inputs.length > 0 && <section className="agents-inputs"><h3>Inputs</h3><ul>{run.inputs.map((name, i) => <li key={i}>{name}</li>)}</ul><small>{run.workflow==='job_application' ? 'Frozen resume snapshot. Review its destination before browser preparation.' : 'Document workflows stay on this PC. Originals are never overwritten. Markdown notation is preserved as source text.'}</small></section>}
        {run.delegation && <section className="agents-child-tasks"><h3>Board tasks</h3><p>{bytes(run.delegation.bytes)} of {bytes(run.delegation.maxBytes)} shared input budget · up to {run.delegation.concurrency} at once · {run.delegation.modelCalls} model calls</p><ul>{run.delegation.children.map(child => <li key={child.id}>{child.name} · {child.status} · {bytes(child.bytes)}</li>)}</ul></section>}
        <section className="agents-activity"><h3>Activity</h3><ol>{detail.events.map(event => <li key={event.sequence}><time dateTime={new Date(event.at).toISOString()}>{new Date(event.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time><span>{event.message}</span></li>)}</ol></section>
        <small className="agents-run-meta">Started {new Date(run.createdAt).toLocaleString()} · {run.modelCalls} model calls · {run.attempts} execution attempts</small>
        </details>
      </> : <div className="agents-empty"><h2>Your work has a home.</h2><p>Select a task to see its progress, answer a question, or open its files. You can close this window while Kite keeps working.</p></div>}</section>
    </div>}
    <MailAccounts state={mailState} refresh={refresh} />
    {health && <details className="agents-access"><summary>Capabilities and access</summary><p>Text and Markdown source to PDF: {health.pdf.engine} {health.pdf.version}. Work runs locally while Kite is running.</p>{health.documents && <p>{health.documents.engine} {health.documents.version}: {health.documents.message}</p>}<p>{health.office.message} Gmail briefings use the connected account. Career Scout reads Greenhouse/Lever and prepares applications in an isolated browser for manual review/submission. Scheduled Gmail and job-board checks are available while Kite and this PC are awake. Lossy compression and Office conversion are unavailable.</p><p>Saved briefs describe an agent’s purpose; each deterministic workflow uses the supplied input and selected settings. It does not execute instructions as code or call a model.</p></details>}
  </main>;
}

function AgentEditor({ mailState, agent, busy, onSave, onClose }: { mailState: MailConnectionState | null; agent: BackgroundAgent | null; busy: boolean; onSave(input: AgentDraft): Promise<BackgroundResult | undefined>; onClose(): void }) {
  const { draft, change, clear, ready } = useTaskDraft(`helper:${agent?.id ?? 'new'}`, () => ({ name: agent?.name ?? '', instructions: agent?.instructions ?? '', style: agent?.style ?? 'readable', workflow: agent?.workflow ?? 'document_pdf', targetMb: agent?.targetBytes ? String(agent.targetBytes / (1024 * 1024)) : '', mail: agent?.mail ?? defaultMail(), career: agent?.career ?? defaultCareer() }));
  const { name, instructions, style, workflow, targetMb, mail, career } = draft;
  const setName = (v: string) => change('name', v), setInstructions = (v: string) => change('instructions', v), setStyle = (v: typeof style) => change('style', v), setWorkflow = (v: BackgroundWorkflow) => change('workflow', v), setTargetMb = (v: string) => change('targetMb', v), setMail = (v: typeof mail) => change('mail', v), setCareer = (v: typeof career) => change('career', v);
  return <form className="agents-composer" key={agent?.id ?? 'new'} onSubmit={e => { e.preventDefault(); void onSave({ name, instructions, workflow, style, ...(workflow === 'inbox_briefing' ? { mail } : {}), ...(workflow === 'career_scout' ? {career} : {}), ...(workflow === 'pdf_optimize' && targetMb ? { targetBytes: target(targetMb) } : {}), ...(agent ? { id: agent.id, expectedRevision: agent.revision } : {}) }).then(result => { if (result?.ok) clear(); }); }}>
    <h3>{agent ? 'Edit helper' : 'Create helper'}</h3>    <label>Task<select value={workflow} onChange={e => setWorkflow(e.target.value as BackgroundWorkflow)}>{Object.entries(workflowLabels).filter(([id])=>id!=='job_application').map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label><label>Name<input autoFocus value={name} onChange={e => setName(e.target.value)} maxLength={80} required /></label>
    <label>Brief<textarea value={instructions} onChange={e => setInstructions(e.target.value)} maxLength={2000} rows={3} placeholder="What will you use this helper for?" /></label>

    {workflow === 'career_scout' ? <CareerFields value={career} change={setCareer} /> : workflow === 'inbox_briefing' ? <MailOptionsFields value={mail} onChange={setMail} state={mailState} /> : workflow === 'pdf_optimize' ? <label>Target size per PDF (MB, optional)<input type="number" min="0.0009765625" max="20" step="any" value={targetMb} onChange={e => setTargetMb(e.target.value)} /></label> : <label>Text PDF layout<select value={style} onChange={e => setStyle(e.target.value as typeof style)}><option value="readable">Readable — 12 pt</option><option value="compact">Compact — 10 pt</option></select></label>}
    <p className="agents-help">The brief describes this helper’s purpose. Its selected task and settings control the deterministic work.</p>
    <div className="agents-actions"><button disabled={!ready || busy || !name.trim() || (workflow === 'inbox_briefing' && !validMail(mail)) || (workflow === 'career_scout' && !validCareer(career))} type="submit">Save helper</button><button type="button" className="ghost" onClick={onClose}>Cancel</button></div>
  </form>;
}
