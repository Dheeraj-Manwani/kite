import { useEffect, useRef, useState } from 'react';

/** Session-only form drafts survive closing the form, changing views, and reopening the library. */
export function useTaskDraft<T extends object>(key: string, initial: () => T) {
  const [draft, setDraft] = useState(initial), [ready, setReady] = useState(false);
  const changed = useRef(false), alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    void window.kite.taskDraft(key).then(value => {
      if (!alive.current) return;
      if (value && !changed.current) {
        try { const saved = JSON.parse(value); setDraft(old => ({ ...old, ...saved })); } catch { /* Keep the blank form. */ }
      }
      setReady(true);
    }).catch(() => { if (alive.current) setReady(true); });
    return () => { alive.current = false; };
  }, [key]);
  const change = <K extends keyof T>(field: K, value: T[K]) => {
    changed.current = true;
    setDraft(old => {
      const next = { ...old, [field]: value };
      void window.kite.saveTaskDraft(key, JSON.stringify(next)).catch((): void => undefined);
      return next;
    });
  };
  const clear = () => { changed.current = true; void window.kite.saveTaskDraft(key, null).catch((): void => undefined); };
  return { draft, change, clear, ready };
}
