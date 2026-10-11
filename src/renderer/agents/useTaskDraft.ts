import { useEffect, useRef, useState } from 'react';

/** Session-only form drafts survive closing the form, changing views, and reopening the library. */
export function useTaskDraft<T extends object>(key: string, initial: () => T) {
  const [draft, setDraft] = useState(initial), [ready, setReady] = useState(false);
  const current = useRef(draft);
  const changed = useRef(false);
  useEffect(() => {
    let alive = true;
    void window.kite.taskDraft(key).then(value => {
      if (!alive) return;
      if (value && !changed.current) {
        try { const saved = JSON.parse(value); current.current = { ...current.current, ...saved }; setDraft(current.current); } catch { /* Keep the blank form. */ }
      }
      setReady(true);
    }).catch(() => { if (alive) setReady(true); });
    return () => { alive = false; };
  }, [key]);
  const changeMany = (patch: Partial<T>) => {
    changed.current = true;
    current.current = { ...current.current, ...patch }; setDraft(current.current);
    void window.kite.saveTaskDraft(key, JSON.stringify(current.current)).catch((): void => undefined);
  };
  const change = <K extends keyof T>(field: K, value: T[K]) => { const patch: Partial<T> = {}; patch[field] = value; changeMany(patch); };
  const clear = () => { changed.current = true; current.current = initial(); setDraft(current.current); void window.kite.saveTaskDraft(key, null).catch((): void => undefined); };
  return { draft, change, changeMany, clear, ready };
}
