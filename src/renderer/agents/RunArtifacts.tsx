import type { BackgroundResult, BackgroundRun } from '../../shared/background';
export const formatBytes = (n: number) => n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`;

export function RunArtifacts({ run, busy, perform }: { run: BackgroundRun; busy: boolean; perform(action: () => Promise<BackgroundResult>): Promise<unknown> }) {
  if (!run.artifacts.length) return null;
  return <section className="agents-results" aria-label="Task results"><h3>{run.status === 'succeeded' ? 'Your files are ready' : 'Files saved so far'}</h3>
    {run.artifacts.map(artifact => <div className="agents-artifact" key={artifact.id}><div><strong>{artifact.name}</strong>
      <small>{formatBytes(artifact.bytes)} · {artifact.mediaType === 'application/pdf' ? `${artifact.pages} ${artifact.pages === 1 ? 'page' : 'pages'}` : 'Downloaded attachment'}</small>
      {artifact.optimization && <p className="agents-size-report">{formatBytes(artifact.optimization.inputBytes)} → {formatBytes(artifact.bytes)}<br />{artifact.optimization.changed ? `Saved ${formatBytes(artifact.optimization.savedBytes)} (${Math.round(100 * artifact.optimization.savedBytes / artifact.optimization.inputBytes)}%). Text and images preserved.` : 'No smaller lossless rewrite. Saved an unchanged copy.'}{artifact.optimization.targetBytes && <><br /><strong>{artifact.optimization.targetMet ? 'Target met' : 'Target not met'}: {formatBytes(artifact.optimization.targetBytes)}</strong></>}</p>}
      {artifact.mediaType !== 'application/pdf' && <small>Untrusted attachment. Save a copy to inspect it.</small>}
    </div>{(artifact.mediaType === 'application/pdf' ? ['preview', 'save', 'open', 'reveal'] as const : ['save', 'reveal'] as const).map(action => <button key={action} disabled={busy} className={action === 'preview' ? 'primary' : undefined} onClick={() => { void perform(() => window.kite.backgroundArtifact({ runId: run.id, artifactId: artifact.id, action })); }}>{({ preview: 'Preview', open: 'Open', reveal: 'Show in folder', save: 'Save a copy' })[action]}</button>)}</div>)}
  </section>;
}
