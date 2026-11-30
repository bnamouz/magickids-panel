'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { trackingCancelCopy as t } from '@/lib/booking/cancellation-copy';

type Props = {
  busy: boolean;
  endpoint: string;
  proof: { id: string; token: string };
  onCancelled: (already: boolean) => void;
  onWorkingChange: (working: boolean) => void;
  date: string;
  time: string;
  first: string;
};

export default function ParentCancelControl({ busy, endpoint, proof, onCancelled, onWorkingChange, date, time, first }: Props) {
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const lock = useRef(false);
  const opener = useRef<HTMLButtonElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const errorLine = useRef<HTMLParagraphElement>(null);
  const id = useId();
  useEffect(() => { if (open) keep.current?.focus(); }, [open]);
  useEffect(() => { if (error) errorLine.current?.focus(); }, [error]);
  useEffect(() => { if (busy) { setNeedsRefresh(false); setError(''); setOpen(false); } }, [busy]);

  function close() {
    setError('');
    setOpen(false);
    opener.current?.focus();
  }
  async function cancel() {
    if (lock.current || busy || needsRefresh || !proof.id || !proof.token) return;
    lock.current = true;
    setWorking(true);
    onWorkingChange(true);
    setError('');
    try {
      const response = await fetch(endpoint, {
        method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel', ...proof, preview: false }),
      });
      const data = await response.json().catch(() => null);
      if (response.ok && data?.cancelled === true) onCancelled(data.already === true);
      else if (data?.error === 'already_cancelled') onCancelled(true);
      else if (['processing', 'rate_limited', 'past_appointment', 'invalid_link', 'not_cancellable'].includes(data?.error)) {
        setNeedsRefresh(true);
        setError(data.error === 'past_appointment' ? t.past : data.error === 'invalid_link' ? t.invalid : data.error === 'not_cancellable' ? t.changeContact : data.error === 'processing' ? t.pending : t.error);
      } else setError(t.error);
    } catch { setError(t.error); }
    finally { lock.current = false; setWorking(false); onWorkingChange(false); }
  }
  return <>
    <button ref={opener} type="button" className="rb-cancel-action" disabled={busy || working} aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => open ? close() : setOpen(true)}>{t.label}</button>
    {open && <div id={id} className="rb-confirm rb-parent-cancel" role="group" aria-labelledby={`${id}-prompt`}
      onKeyDown={e => { if (e.key === 'Escape' && !working) close(); }}>
      <p id={`${id}-prompt`}>{t.prompt.split(/\{(date|time|first)\}/).map((part, i) =>
        part === 'date' && i % 2 ? <bdi key={i}>{date}</bdi>
          : part === 'time' && i % 2 ? <bdi key={i}>{time}</bdi>
          : part === 'first' && i % 2 ? <bdi key={i}>{first}</bdi> : part)}</p>
      {error && <p tabIndex={-1} ref={errorLine} role="alert">{error}</p>}
      {working && <span className="sr-only" role="status">{t.busy}</span>}
      <div className="rb-actions">
        <button ref={keep} type="button" disabled={working} onClick={close}>{t.keep}</button>
        <button type="button" className="rb-cancel-action rb-cancel-confirm" disabled={busy || working || needsRefresh} onClick={() => void cancel()}>{working ? t.busy : t.confirm}</button>
      </div>
    </div>}
  </>;
}
