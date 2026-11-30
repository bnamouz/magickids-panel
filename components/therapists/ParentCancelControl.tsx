'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { trackingCancelCopy as t } from '@/lib/booking/cancellation-copy';
import { bookingDate, bookingTime } from './booking-ui';

type Props = {
  busy: boolean;
  endpoint: string;
  proof: { id: string; token: string };
  onCancelled: (already: boolean) => void;
  onWorkingChange: (working: boolean) => void;
  first: string;
  recovering: boolean;
};

export default function ParentCancelControl({ busy, endpoint, proof, onCancelled, onWorkingChange, first, recovering }: Props) {
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState<'preview' | 'submit' | null>(null);
  const [start, setStart] = useState('');
  const [updated, setUpdated] = useState(false);
  const [notice, setNotice] = useState('');
  const [retry, setRetry] = useState<'preview' | 'submit' | null>(null);
  const lock = useRef(false);
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const noticeLine = useRef<HTMLParagraphElement>(null);
  const id = useId();
  useEffect(() => {
    if (open && working === 'preview') panel.current?.focus();
    if (open && !working) (noticeLine.current ?? keep.current)?.focus();
  }, [open, working, notice]);
  useEffect(() => { if (busy) setOpen(false); }, [busy]);

  function close() {
    setOpen(false);
    opener.current?.focus();
  }

  async function check(confirmedStart?: string, changed = false) {
    if (lock.current || busy || !proof.id || !proof.token) return;
    const preview = confirmedStart === undefined;
    let recheck = false;
    lock.current = true;
    setWorking(preview ? 'preview' : 'submit');
    onWorkingChange(true);
    setNotice('');
    setRetry(null);
    if (preview) {
      setStart('');
      setUpdated(changed);
    }
    try {
      const response = await fetch(endpoint, {
        method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel', ...proof, preview, ...(!preview && {start: confirmedStart}) }),
      });
      const data = await response.json().catch(() => null);
      if (response.ok && data?.cancelled === true) onCancelled(preview || data.already === true);
      else if (data?.error === 'already_cancelled') onCancelled(true);
      else if (response.ok && preview && data?.cancelled === false && typeof data.start === 'string' && Number.isFinite(Date.parse(data.start))) {
        setStart(data.start);
        if (changed) setNotice(t.changed);
      } else if (!preview && data?.error === 'changed') {
        recheck = true;
      } else if (data?.error === 'processing') {
        setNotice(preview ? t.pending : t.confirmPending);
        setRetry(preview ? 'preview' : 'submit');
      } else if (['past_appointment', 'invalid_link', 'not_cancellable'].includes(data?.error)) {
        setStart('');
        setNotice(data.error === 'past_appointment' ? t.past : data.error === 'invalid_link' ? t.invalid : t.changeContact);
      } else {
        setNotice(t.error);
        setRetry(preview ? 'preview' : 'submit');
      }
    } catch {
      setNotice(t.error);
      setRetry(preview ? 'preview' : 'submit');
    } finally {
      lock.current = false;
      if (recheck) void check(undefined, true);
      else {
        setWorking(null);
        onWorkingChange(false);
      }
    }
  }
  return <>
    <button ref={opener} type="button" className="rb-cancel-action" disabled={busy || !!working} aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => { if (open) close(); else { setOpen(true); void check(); } }}>{recovering ? t.retryConfirm : t.label}</button>
    {open && <div id={id} ref={panel} tabIndex={-1} className="rb-confirm rb-parent-cancel" role="group" aria-label={t.label}
      onKeyDown={e => { if (e.key === 'Escape' && !working) close(); }}>
      {notice && <p tabIndex={-1} ref={noticeLine} role="alert">{notice}</p>}
      {start && (retry === 'submit' || working === 'submit' || (recovering && !updated)
        ? <p>{t.date} <bdi>{bookingDate(start)} · {bookingTime(start)}</bdi></p>
        : <p>{(updated ? t.confirmChanged : t.prompt).split(/\{(date|time|first)\}/).map((part, i) =>
        part === 'date' && i % 2 ? <bdi key={i}>{bookingDate(start)}</bdi>
          : part === 'time' && i % 2 ? <bdi key={i}>{bookingTime(start)}</bdi>
          : part === 'first' && i % 2 ? <bdi key={i}>{first}</bdi> : part)}</p>)}
      {working && <p role="status">{working === 'preview' ? t.loading : t.busy}</p>}
      <div className="rb-actions">
        <button ref={keep} type="button" disabled={!!working} onClick={close}>{start && retry !== 'submit' && (!recovering || updated) ? t.keep : t.close}</button>
        {retry === 'preview' && <button type="button" disabled={busy || !!working} onClick={() => void check()}>{t.retry}</button>}
        {start && <button type="button" className="rb-cancel-action rb-cancel-confirm" disabled={busy || !!working} onClick={() => void check(start)}>
          {retry === 'submit' ? t.retryConfirm : t.confirm}
        </button>}
      </div>
    </div>}
  </>;
}
