'use client';

import { useEffect, useRef, useState } from 'react';
import type { BookingLanguage } from '@/lib/booking/copy';
import { cancelCopy } from '@/lib/booking/cancellation-copy';
import { bookingLocale } from '@/lib/booking/format';
import styles from './booking.module.css';

type Kind = 'booking' | 'appointment' | 'treatment';
type Link = { id: string; token: string; clinic: 'pediatrics' | 'adhd'; kind: Kind };
type State = 'loading' | 'ready' | 'working' | 'cancelled' | 'already' | 'past' | 'invalid' | 'temporary' | 'pending' | 'confirmPending' | 'blocked' | 'rate';
const key = 'mk-cancel:v1';
const storageTtl = 30 * 60_000;
const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function validLink(value: unknown): value is Link {
  if (!value || typeof value !== 'object') return false;
  const item = value as Link;
  return typeof item.id === 'string' && idPattern.test(item.id) && typeof item.token === 'string' && /^[a-f0-9]{64}$/.test(item.token)
    && (item.clinic === 'pediatrics' || item.clinic === 'adhd')
    && ['booking','appointment','treatment'].includes(item.kind);
}
function store(value: Link | null) {
  try { if (value) sessionStorage.setItem(key, JSON.stringify({ ...value, savedAt: Date.now() })); else sessionStorage.removeItem(key); } catch { /* Storage may be unavailable. */ }
}
function readLink(): Link | null {
  if (location.href.includes('#')) {
    const hash = new URLSearchParams(location.hash.slice(1));
    const value = { id: hash.get('id'), token: hash.get('token'), clinic: hash.get('clinic') ?? 'pediatrics', kind: hash.get('kind') ?? 'booking' };
    const link = hash.getAll('id').length === 1 && hash.getAll('token').length === 1 && hash.getAll('kind').length <= 1 && hash.getAll('clinic').length <= 1 && validLink(value) ? value : null;
    store(link);
    history.replaceState(history.state, '', location.pathname + location.search);
    return link;
  }
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    const age = Date.now() - value?.savedAt;
    if (validLink(value) && Number.isFinite(age) && age >= 0 && age < storageTtl) {
      const { id, token, kind, clinic } = value;
      return { id, token, kind, clinic };
    }
    store(null);
    return null;
  } catch { store(null); return null; }
}
function fromError(code: unknown): State {
  if (code === 'past_appointment') return 'past';
  if (code === 'already_cancelled') return 'already';
  if (code === 'invalid_link' || code === 'bad_link_format') return 'invalid';
  if (code === 'not_cancellable') return 'blocked';
  if (code === 'processing') return 'pending';
  if (code === 'rate_limited') return 'rate';
  return 'temporary';
}

export default function CancelBooking({ language }: { language: BookingLanguage }) {
  const t = cancelCopy[language];
  const [link, setLink] = useState<Link | null>(null);
  const [state, setState] = useState<State>('loading');
  const [start, setStart] = useState('');
  const [changed, setChanged] = useState(false);
  const active = useRef<AbortController | null>(null);
  const submitting = useRef(false);
  const feedback = useRef<HTMLParagraphElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const moveFocus = useRef(false);

  async function run(value: Link, confirmedStart?: string) {
    if (submitting.current) return;
    const preview = confirmedStart === undefined;
    let recheck = false;
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    submitting.current = !preview;
    setState(preview ? 'loading' : 'working');
    try {
      const response = await fetch('/api/booking/cancel', {
        method: 'POST', cache: 'no-store', signal: request.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: value.id, token: value.token, kind: value.kind,
          ...(value.kind === 'booking' && {clinic: value.clinic}),
          preview, ...(!preview && {start: confirmedStart}),
        }),
      });
      const data = await response.json().catch(() => null);
      if (request.signal.aborted) return;
      if (!preview && data?.error === 'changed') {
        setChanged(true);
        recheck = true;
        return;
      }
      const next = !response.ok || !data
        ? (!preview && data?.error === 'processing' ? 'confirmPending' : fromError(data?.error))
        : data.cancelled === true ? (preview || data.already === true ? 'already' : 'cancelled')
        : preview && data.cancelled === false && typeof data.start === 'string' && Number.isFinite(Date.parse(data.start)) ? 'ready' : 'temporary';
      if (['cancelled','already','past','invalid','blocked'].includes(next)) store(null);
      if (next === 'ready') setStart(data.start);
      setState(next);
    } catch { if (!request.signal.aborted) setState('temporary'); }
    finally {
      if (active.current === request) {
        active.current = null;
        submitting.current = false;
        if (recheck) void run(value);
      }
    }
  }

  useEffect(() => {
    function open() {
      active.current?.abort();
      submitting.current = false;
      setStart('');
      setChanged(false);
      const value = readLink();
      setLink(value);
      if (value) void run(value);
      else setState('invalid');
    }
    open();
    window.addEventListener('hashchange', open);
    return () => { active.current?.abort(); window.removeEventListener('hashchange', open); };
  }, []);
  useEffect(() => {
    if (moveFocus.current && state !== 'loading' && state !== 'working') {
      (feedback.current ?? titleRef.current)?.focus();
      moveFocus.current = false;
    }
  }, [state]);

  const kind = link?.kind === 'treatment' ? 'therapy'
    : link?.kind === 'appointment' || link?.clinic === 'adhd' ? 'institute' : 'pediatrics';
  const phone = kind === 'pediatrics' ? '054-349-6656' : '054-402-0043';
  const home = `https://magickidsinstitute.com/index.html?lang=${language}`;
  const ready = state === 'ready' || state === 'working' || state === 'confirmPending';
  const retry = state === 'temporary' || state === 'pending' || state === 'rate';
  const error = retry || state === 'invalid' || state === 'blocked' || state === 'confirmPending';
  const message = state === 'cancelled' || state === 'already' || state === 'past' || state === 'invalid' || state === 'temporary' || state === 'pending' || state === 'confirmPending' || state === 'blocked' || state === 'rate' ? t[state] : null;
  const messageText = message?.replace('{contact}', kind === 'pediatrics' ? t.contactPediatrics : t.contactInstitute);
  const phoneParts = messageText?.split('{phone}');
  const title = t.titles[kind].split('Magic Kids');
  return <main className={styles.page} dir={language === 'en' ? 'ltr' : 'rtl'} lang={language}>
    <section className={`${styles.panel} ${styles.cancelPanel}`} aria-labelledby="cancel-title">
      <h1 id="cancel-title" ref={titleRef} tabIndex={-1} className={styles.cancelTitle}>{title[0]}{title.length > 1 && <><bdi className={styles.cancelBrand} dir="ltr">Magic Kids</bdi>{title[1]}</>}</h1>
      {state === 'loading' && <p role="status">{t.loading}</p>}
      {state === 'ready' && changed && <p role="alert" ref={feedback} tabIndex={-1} className={styles.fundNote}>{t.changed}</p>}
      {ready && <>
        {state === 'ready' && <p>{t.intro}</p>}
        <div className={styles.selection}><span>{t.date}</span><strong><time dateTime={start}>{new Intl.DateTimeFormat(bookingLocale(language), { timeZone: 'Asia/Jerusalem', dateStyle: 'full', timeStyle: 'short' }).format(new Date(start))}</time></strong></div>
      </>}
      {phoneParts && <p ref={feedback} tabIndex={-1} className={error ? styles.error : styles.fundNote} role={error ? 'alert' : 'status'}>{phoneParts[0]}{phoneParts.length > 1 && <><a href={`tel:+972${phone.slice(1).replaceAll('-', '')}`}><bdi dir="ltr">{phone}</bdi></a>{phoneParts[1]}</>}</p>}
      {ready && <>
        <button type="button" className={`${styles.primary} ${styles.cancelDanger}`} disabled={state === 'working'} onClick={() => {
          if (link && start) { moveFocus.current = true; setChanged(false); void run(link, start); }
        }}>{state === 'confirmPending' ? t.retryConfirm : t.confirm}</button>
        {state === 'working' && <p role="status" className={styles.muted}>{t.busy}</p>}
      </>}
      {retry && link && <div className={styles.cancelHelp}><button type="button" className={styles.linkButton} onClick={() => { moveFocus.current = true; void run(link); }}>{t.retry}</button></div>}
      {state !== 'loading' && state !== 'working' && <p className={styles.cancelBack}><a href={home}>{state === 'ready' ? t.keep : t.home}</a></p>}
    </section>
  </main>;
}
