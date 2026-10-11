import { useState } from 'react';
import { backgroundLimits, workflowLabels, type BackgroundAgent, type BackgroundFile, type BackgroundWorkflow, type BackgroundRun } from '../../shared/background';
import type { MailConnectionState } from '../../shared/mail';
import { CareerFields, defaultCareer, validCareer } from './CareerControls';
import { MailOptionsFields, defaultMail, validMail } from './MailControls';
import { useTaskDraft } from './useTaskDraft';
import { formatBytes as bytes } from './RunArtifacts';
const accepts = (file: BackgroundFile, workflow: BackgroundWorkflow) => workflow === 'pdf_optimize' ? file.kind === 'pdf' : workflow === 'text_pdf' ? !file.kind || file.kind === 'text' : file.kind !== 'pdf';
const target = (mb: string) => mb ? Math.round(Number(mb) * 1024 * 1024) : undefined;

function SelectedFiles({ files, onRemove }: { files: BackgroundFile[]; onRemove(id: string): void }) {
  return <ul className="agents-chosen-files">{files.map(file => <li key={file.id}><span>{file.name} <small>{bytes(file.bytes)}</small></span><button type="button" aria-label={`Remove ${file.name}`} onClick={() => onRemove(file.id)}>Remove</button></li>)}</ul>;
}

export function RunComposer({ mailState, agents, busy, onClose, onStart, onError }: { mailState: MailConnectionState | null; agents: BackgroundAgent[]; busy: boolean; onClose(): void; onStart(input: import('../../shared/background').StartRunInput): Promise<import('../../shared/background').BackgroundResult | undefined>; onError(message: string): void }) {
  const { draft, changeMany, clear, ready } = useTaskDraft('new-task', () => ({ requestId: crypto.randomUUID(), title: 'My task', text: '', agentId: '', workflow: '' as BackgroundWorkflow | '', targetMb: '', files: [] as BackgroundFile[], mail: defaultMail(), career: defaultCareer() }));
  const { title, text, agentId, workflow, targetMb, files, mail, career } = draft;
  const change = <K extends keyof typeof draft>(field: K, value: typeof draft[K]) => changeMany({ [field]: value, requestId: crypto.randomUUID() });
  const setTitle = (v: string) => change('title', v), setText = (v: string) => change('text', v), setAgentId = (v: string) => change('agentId', v), setWorkflow = (v: BackgroundWorkflow) => change('workflow', v), setTargetMb = (v: string) => change('targetMb', v), setFiles = (v: BackgroundFile[]) => change('files', v), setMail = (v: typeof mail) => change('mail', v), setCareer = (v: typeof career) => change('career', v);
  const [choosing, setChoosing] = useState(false);
  const agent = agents.find(a => a.id === agentId), selectedWorkflow = agent?.workflow ?? workflow;
  const choose = async () => { setChoosing(true); try { const result = await window.kite.chooseBackgroundFiles(); if (result.ok) { if (result.files.length) setFiles(result.files); } else onError(result.error); } catch { onError('Files could not be selected.'); } finally { setChoosing(false); } };
  return <form className="agents-composer" onSubmit={e => { e.preventDefault(); if (!selectedWorkflow) return; void onStart({ requestId: draft.requestId, title, ...(agentId ? { agentId } : { workflow: selectedWorkflow, ...(workflow === 'pdf_optimize' && targetMb ? { targetBytes: target(targetMb) } : {}), ...(workflow === 'inbox_briefing' && mail.accountId ? { mail } : {}), ...(workflow === 'career_scout' && validCareer(career) ? {career} : {}) }), ...(selectedWorkflow !== 'pdf_optimize' && selectedWorkflow !== 'inbox_briefing' && selectedWorkflow !== 'career_scout' && text.trim() ? { text } : {}), fileIds: ['inbox_briefing','career_scout'].includes(selectedWorkflow) ? [] : files.map(f => f.id) }).then(result => { if (result?.ok) clear(); }); }}>
    <div className="agents-section-title"><h2>New task</h2><button type="button" className="ghost" onClick={onClose}>Close</button></div>
    <label>What would you like to do?<select aria-label="Document task" value={agentId ? 'helper' : workflow} onChange={e => { if (e.target.value === 'helper') { setAgentId(agents[0]?.id ?? ''); } else { setAgentId(''); setWorkflow(e.target.value as BackgroundWorkflow); } }}><option value="">Choose a task</option><option value="document_pdf">Make a PDF from text or images</option><option value="pdf_optimize">Reduce PDF size (lossless)</option><option value="inbox_briefing">Read a Gmail briefing</option><option value="career_scout">Find jobs on saved boards</option>{agents.length > 0 && <option value="helper">Use a saved helper</option>}</select></label>
    {agentId && <label>Saved helper<select value={agentId} onChange={e => { setAgentId(e.target.value); }}>{agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>}
    {!!selectedWorkflow && <>
    <label>Task name<input value={title} onChange={e => { setTitle(e.target.value); }} maxLength={120} required /></label>
    {!agent && workflow === 'pdf_optimize' && <label>Target size per PDF (MB, optional)<input type="number" min="0.0009765625" max="20" step="any" value={targetMb} onChange={e => { setTargetMb(e.target.value); }} placeholder="No target" /></label>}
    {agent && <p className="agents-help">{workflowLabels[agent.workflow]}{agent.targetBytes ? ` · target ${bytes(agent.targetBytes)} per PDF` : ''}</p>}
    {selectedWorkflow !== 'pdf_optimize' && selectedWorkflow !== 'inbox_briefing' && selectedWorkflow !== 'career_scout' && <label>Text or Markdown source<textarea value={text} onChange={e => { setText(e.target.value); }} maxLength={backgroundLimits.textChars} rows={6} placeholder="Paste text or choose text/image files below. Markdown is preserved as source text." /></label>}
    {selectedWorkflow === 'career_scout' ? agent ? <p>Saved job boards and filters will be reviewed before discovery.</p> : <CareerFields value={career} change={v => {setCareer(v);}} /> : selectedWorkflow === 'inbox_briefing' ? agent ? <p>Saved Gmail search: {agent.mail?.query}. Account and search will be reviewed before reading.</p> : <MailOptionsFields value={mail} onChange={v => { setMail(v); }} state={mailState} /> : <>
    <div className="agents-actions"><button type="button" disabled={choosing || busy} onClick={() => { void choose(); }}>{choosing ? 'Checking files…' : 'Choose files'}</button></div>
    <SelectedFiles files={files} onRemove={id => { setFiles(files.filter(f => f.id !== id)); }} />
    <p className="agents-help">{selectedWorkflow === 'pdf_optimize' ? 'Choose PDFs. Kite preserves text and images. If it can’t reduce the size, it saves an unchanged copy. A size target is a goal.' : selectedWorkflow === 'text_pdf' ? 'Choose UTF-8 .txt or .md files.' : 'Choose text, Markdown, PNG or JPEG files. Each file becomes a separate PDF.'} Originals stay untouched. Without input, the run waits for you.</p>
    {files.some(f => !accepts(f, selectedWorkflow)) && <p role="alert">Remove files that do not match this task, or change the task.</p>}
    </>}
    <button type="submit" disabled={!ready || busy || choosing || !title.trim() || (selectedWorkflow === 'career_scout' ? !agent && !validCareer(career) : selectedWorkflow === 'inbox_briefing' ? !agent && mail.accountId !== '' && !validMail(mail) : files.some(f => !accepts(f, selectedWorkflow)))}>{busy ? 'Starting…' : 'Start task'}</button>
    </>}
    <small>Closing keeps your draft. Accepted tasks keep working while Kite is running.</small>
  </form>;
}

export function RunRequest({ mailState, run, busy, onAnswer }: { mailState: MailConnectionState | null; run: BackgroundRun; busy: boolean; onAnswer(input: import('../../shared/background').RunAnswer): Promise<unknown> }) {
  const request = run.request;
  const { draft, change, ready } = useTaskDraft(`input:${request.id}`, () => ({ text: '', files: [] as BackgroundFile[], mail: defaultMail(), career: defaultCareer() }));
  const { text, files, mail, career } = draft;
  const setText = (v: string) => change('text', v), setFiles = (v: BackgroundFile[]) => change('files', v), setMail = (v: typeof mail) => change('mail', v), setCareer = (v: typeof career) => change('career', v);
  const [choosing, setChoosing] = useState(false), [error, setError] = useState('');
  const choose = async () => { setChoosing(true); try { const result = await window.kite.chooseBackgroundFiles(); if (result.ok) { if (result.files.length) setFiles(result.files); } else setError(result.error); } catch { setError('Files could not be selected.'); } finally { setChoosing(false); } };
  busy = busy || !ready;
  const base = { runId: run.id, requestId: request.id, expectedRevision: run.revision };
  return <section className="agents-request" aria-label="Your input"><h3>{request.kind === 'approval' ? 'Your approval' : 'Add input'}</h3><p>{request.message}</p>
    {request.kind === 'career_input' ? <form onSubmit={e => {e.preventDefault();void onAnswer({...base,career});}}><CareerFields value={career} change={setCareer} /><button disabled={busy||!validCareer(career)}>Continue task</button></form> : request.kind === 'mail_input' ? <form onSubmit={e => { e.preventDefault(); void onAnswer({ ...base, mail }); }}><MailOptionsFields value={mail} onChange={setMail} state={mailState} /><button disabled={busy || !validMail(mail)}>Continue task</button></form> : request.kind === 'mail_access' ? <><p>Account: {run.mail?.email}. Connect or reconnect it in Mail accounts below. This run cannot switch mailboxes.</p><button disabled={busy || !mailState?.accounts.some(a => a.id === run.mail?.accountId && a.status === 'connected')} onClick={() => { void onAnswer({ ...base, approved: true }); }}>Review and resume</button></> : request.kind === 'input' ? <form onSubmit={e => { e.preventDefault(); void onAnswer({ ...base, ...(run.workflow !== 'pdf_optimize' && text.trim() ? { text } : {}), fileIds: files.map(f => f.id) }); }}>{run.workflow !== 'pdf_optimize' && <label>Text to convert<textarea value={text} onChange={e => setText(e.target.value)} rows={5} maxLength={backgroundLimits.textChars} /></label>}<div className="agents-actions"><button type="button" disabled={choosing || busy} onClick={() => { void choose(); }}>{choosing ? 'Checking files…' : 'Choose files'}</button></div><SelectedFiles files={files} onRemove={id => setFiles(files.filter(f => f.id !== id))} />{error && <p role="alert">{error}</p>}{files.some(f => !accepts(f, run.workflow ?? 'text_pdf')) && <p role="alert">Choose files that match this task.</p>}<button disabled={busy || choosing || (!text.trim() && !files.length) || files.some(f => !accepts(f, run.workflow ?? 'text_pdf'))}>Continue task</button></form> : <>
      <p>{run.workflow === 'inbox_briefing' ? run.mail?.email : run.inputs.join(', ')} · local output · no external model upload</p><div className="agents-actions"><button disabled={busy} onClick={() => { void onAnswer({ ...base, approved: true }); }}>{run.workflow === 'career_scout' ? 'Approve job discovery' : run.workflow === 'inbox_briefing' ? 'Approve this mail search' : 'Approve these PDFs'}</button><button disabled={busy} className="ghost" onClick={() => { void onAnswer({ ...base, approved: false }); }}>Decline</button></div>
      {request.expiresAt && <small>Review by {new Date(request.expiresAt).toLocaleString()}.</small>}
    </>}
  </section>;
}
