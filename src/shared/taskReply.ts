import { statusLabels, type BackgroundRun } from './background';
/** These replies use verified task metadata. They never read files or approve waiting work. */
export function taskReply(run: BackgroundRun, question: string) {
  const status = `${run.title}: ${statusLabels[run.status]}. ${run.message}`;
  if (/\b(size|smaller|compress|large|target|bytes)\b/i.test(question) && run.artifacts.length) {
    return [status, ...run.artifacts.map(file => {
      const report = file.optimization;
      return `${file.name}: ${file.bytes.toLocaleString()} bytes${file.pages ? `, ${file.pages} pages` : ''}.${report ? ` Saved ${report.savedBytes.toLocaleString()} bytes.${report.targetBytes ? ` Requested size: ${report.targetBytes.toLocaleString()} bytes; ${report.targetMet ? 'reached' : 'not reached'}.` : ''}` : ''}`;
    }), 'Preview the saved file before using it. A smaller size is not always possible with the available conversion.'].join('\n\n');
  }
  if (/\b(save|open|preview|file|download)\b/i.test(question)) return `${status}\n\n${run.artifacts.length ? 'Use Preview or Save on this task’s file card. Saving asks you to choose a location.' : 'No saved file is available yet. The task card shows what it needs next.'} I can explain status and saved file sizes here. I cannot answer questions about the file’s contents from this card.`;
  return `${status}\n\n${run.request ? `Waiting for you: ${run.request.message} Use this task’s input or review card to continue. This reply does not approve it.` : run.status === 'paused' ? 'Use Resume on this task’s card to continue.' : 'Use Open task to inspect its saved details.'}\n\nYou can ask about status, saving, or file size. To retry, stop, or approve work, use the named task’s controls.`;
}
