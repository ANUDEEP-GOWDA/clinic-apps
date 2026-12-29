'use client';

import { useEffect, useRef, useState } from 'react';

type StoredDraft<T> = {
  open: boolean;
  values: T;
};

export default function useFormDraft<T>(key: string, initialValues: T, initialOpen = true) {
  const [values, setValues] = useState<T>(initialValues);
  const [open, setOpen] = useState(initialOpen);
  const [ready, setReady] = useState(false);
  const initialValuesRef = useRef(initialValues);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw) {
        const draft = JSON.parse(raw) as StoredDraft<T>;
        if (draft && 'values' in draft) {
          setValues(draft.values);
          setOpen(draft.open);
        }
      }
    } catch {
      window.localStorage.removeItem(key);
    } finally {
      setReady(true);
    }
  }, [key]);

  useEffect(() => {
    if (!ready) return;
    const timeout = window.setTimeout(() => {
      if (!open) {
        window.localStorage.removeItem(key);
        return;
      }
      window.localStorage.setItem(key, JSON.stringify({ open, values } satisfies StoredDraft<T>));
    }, 250);
    return () => window.clearTimeout(timeout);
  }, [key, open, ready, values]);

  function clearDraft() {
    window.localStorage.removeItem(key);
    setValues(initialValuesRef.current);
    setOpen(false);
  }

  return { values, setValues, open, setOpen, clearDraft };
}
