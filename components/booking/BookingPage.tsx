'use client';
import { INSTITUTE_MAP_URL } from '@/lib/addresses';
import { track } from '@/lib/analytics/client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { bookingCopy, type BookingLanguage } from '@/lib/booking/copy';
import { bookingLocale } from '@/lib/booking/format';
import { localParts, TIME_ZONE, type Clinic } from '@/lib/booking/schedule';
import styles from './booking.module.css';
import WorkdayRequest from './WorkdayRequest';
import DoctorRequest from './DoctorRequest';
import PaymentRequest, { type CardPrices } from './PaymentRequest';
import { paymentCopy, paymentLinkExpiredCopy } from '@/lib/booking/payment-copy';
import { FUNDS, type Fund } from '@/lib/booking/payments';

type Confirmation = { confirmed: true; clinic: Clinic; start: string; durationMinutes: number; reference: string; cancellationToken?: string; whatsapp?: string };
const origin = 'https://magickidsinstitute.com';
function extractToken(value: string) {
  const trimmed = value.trim();
  if (/^(?:[0-9a-f-]{36}|[0-9a-f]{48})$/i.test(trimmed)) return trimmed;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' || url.hostname !== 'app.magickidsinstitute.com') return '';
    return url.pathname.match(/^\/questionnaire\/parent\/([0-9a-f-]{36}|[0-9a-f]{48})\/?$/i)?.[1] ?? '';
  } catch { return ''; }
}
export default function BookingPage({ clinic, initialLanguage, cardEnabled = false, cardPrices }: { clinic: Clinic; initialLanguage: BookingLanguage; cardEnabled?: boolean; cardPrices?: CardPrices | null }) {
  const [language, setLanguage] = useState(initialLanguage);
  const t = bookingCopy[language];
  const p = paymentCopy[language];
  const [fund, setFund] = useState<Fund | ''>('');
  const [sheli, setSheli] = useState(false);
  const [moxo, setMoxo] = useState(false);
  // Stages of a paid MOXO test: chosen here by a Maccabi family without Maccabi Sheli, read from the approved payment otherwise.
  const [moxoStages, setMoxoStages] = useState<'' | 'both' | 'first'>('');
  const [payToken, setPayToken] = useState('');
  const [payReady, setPayReady] = useState(false);
  const [payError, setPayError] = useState('');
  const [initialMethod, setInitialMethod] = useState<'card' | 'bank' | null>(null);
  const locale = bookingLocale(language);
  const [visitType, setVisitType] = useState<'assessment' | 'followup' | 'flu'>('assessment');
  const [slots, setSlots] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [remindersEnabled, setRemindersEnabled] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [day, setDay] = useState('');
  const [month, setMonth] = useState(() => localParts(new Date()).date.slice(0, 7));
  const [start, setStart] = useState('');
  const [checkedToken, setCheckedToken] = useState('');
  const [intakeReady, setIntakeReady] = useState(false);
  const [intakeAttempt, setIntakeAttempt] = useState(0);
  const [intakeLink, setIntakeLink] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const retryBody = useRef<Record<string, unknown> | null>(null);
  const expiredAlert = useRef<HTMLParagraphElement>(null);
  const load = useCallback(async (signal?: AbortSignal) => {
    if (clinic === 'adhd' && visitType === 'assessment' && !checkedToken) { setSlots([]); setLoading(false); return; }
    setLoading(true); setUnavailable(false);
    try {
      const response = clinic === 'adhd' && visitType === 'assessment'
        ? await fetch('/api/booking/adhd/availability', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ parentToken: checkedToken }), cache: 'no-store', signal })
        : await fetch(`/api/booking/${clinic}?visitType=${visitType}`, { cache: 'no-store', signal });
      const data = await response.json();
      if (signal?.aborted) return;
      if (!response.ok && clinic === 'adhd' && visitType === 'assessment') { setIntakeReady(false); setSlots([]); setError(data.error || 'unavailable'); return; }
      if (!response.ok || data.clinic !== clinic || !Array.isArray(data.slots)) throw new Error();
      if (clinic === 'adhd' && visitType === 'assessment') setIntakeReady(true);
      setSlots(data.slots);
      setRemindersEnabled(data.remindersEnabled === true);
      setStart('');
      if (data.slots[0]) { const first = localParts(new Date(data.slots[0])).date; setDay(first); setMonth(first.slice(0, 7)); }
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
      setSlots([]); setUnavailable(true);
    } finally { if (!signal?.aborted) setLoading(false); }
  }, [clinic, visitType, checkedToken, intakeAttempt]);
  useEffect(() => { const controller = new AbortController(); void load(controller.signal); return () => controller.abort(); }, [load]);
  useEffect(() => {
    if (clinic === 'adhd') {
      const params = new URLSearchParams(window.location.search);
      if (params.get('visitType') === 'followup') setVisitType('followup');
      const method = params.get('method');
      if (method === 'card' || method === 'bank') setInitialMethod(method);
    }
    if (clinic === 'pediatrics' && new URLSearchParams(window.location.search).get('visit') === 'flu') setVisitType('flu');
    const hash = new URLSearchParams(window.location.hash.slice(1));
    const pay = hash.get('pay');
    if (pay && clinic === 'adhd' && /^[0-9a-f]{48}$/.test(pay)) {
      setPayToken(pay);
      fetch('/api/booking/adhd/payment/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ payToken: pay }), cache: 'no-store' })
        .then(r => r.json()).then(d => { if (d.ok) { setFund(d.fund); setMoxo(d.moxo === true); setMoxoStages(d.moxoStages === 'first' || d.moxoStages === 'both' ? d.moxoStages : ''); setVisitType(d.visitType); setPayReady(true); } else setPayError(d.error || 'invalid_payment'); })
        .catch(() => setPayError('invalid_payment'));
    }
    const token = hash.get('token');
    if (token && clinic === 'adhd') {
      setIntakeLink(token); setCheckedToken(extractToken(token));
      history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }, [clinic]);
  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = language === 'en' ? 'ltr' : 'rtl';
    document.title = `${t[clinic]} | ${t.institute}`;
    const current = new URL(window.location.href); current.searchParams.set('lang', language);
    history.replaceState(null, '', current.pathname + current.search);
  }, [language, clinic, t]);

  const days = [...new Set(slots.map(slot => localParts(new Date(slot)).date))];
  const times = slots.filter(slot => localParts(new Date(slot)).date === day);
  const monthStart = new Date(`${month}-01T12:00:00Z`);
  const monthLength = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 0)).getUTCDate();
  const months = [...new Set(days.map(date => date.slice(0, 7)))];
  const monthIndex = months.indexOf(month);
  const displayTime = (iso: string) => new Intl.DateTimeFormat(locale, { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
  const displayDate = (iso: string) => new Intl.DateTimeFormat(locale, { timeZone: TIME_ZONE, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(iso));
  const errorText = t.errors[error as keyof typeof t.errors] ?? p.errors[error] ?? t.errors.unavailable;
  const expiredOnSubmit = payError === 'payment_expired_submit';
  const paymentExpired = clinic === 'adhd' && (payError === 'payment_expired' || expiredOnSubmit);
  const needsPayment = clinic === 'adhd' && !!fund && fund !== 'maccabi' && !payReady && !paymentExpired;
  const gated = clinic === 'adhd' && (!fund || needsPayment || paymentExpired);
  const [expiredBeforePhone, expiredAfterPhone] = paymentLinkExpiredCopy[language][expiredOnSubmit ? 'submit' : 'open'].split('054-402-0043');
  useEffect(() => { if (expiredOnSubmit) expiredAlert.current?.focus(); }, [expiredOnSubmit]);
  const phoneContacts = clinic === 'pediatrics' ? [
    { href: 'https://wa.me/972543496656', number: '054-349-6656', label: t.clinicPhone },
    { href: 'tel:+97248717911', number: '04-871-7911', label: t.clinicSecretary },
  ] : [{ href: 'https://wa.me/972544020043', number: '054-402-0043', label: t.contact }];
  const phoneLinks = (className?: string) => phoneContacts.map(contact => <a key={contact.href} href={contact.href} className={className}><span>{contact.label}</span><b dir="ltr">{contact.number}</b></a>);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (!uncertain && (!form.reportValidity() || !start)) return;
    const fields = new FormData(form);
    const token = checkedToken;
    if (clinic === 'adhd' && visitType === 'assessment' && !token) { setError('invalid_intake'); return; }
    const body = retryBody.current ?? {
      requestId: crypto.randomUUID(), start, visitType,
      childName: String(fields.get('childName') ?? '').trim(), childId: String(fields.get('childId') ?? '').trim(), parentName: String(fields.get('parentName') ?? '').trim(),
      language, reminderConsent: fields.get('reminderConsent') === 'on',
      phone: String(fields.get('phone') ?? '').trim(), consent: fields.get('consent') === 'on', website: String(fields.get('website') ?? ''),
      ...(clinic === 'adhd' && visitType === 'assessment' ? { parentToken: token } : {}),
      ...(clinic === 'adhd' && fund ? { fund, ...(fund === 'maccabi' ? { maccabiSheli: sheli } : {}), ...(visitType === 'assessment' ? { moxo, ...(fund === 'maccabi' && moxo && !sheli && moxoStages ? { moxoStages } : {}) } : {}), ...(fund !== 'maccabi' && payToken ? { payToken } : {}) } : {}),
    };
    retryBody.current = body;
    setSending(true); setError('');
    try {
      const response = await fetch(`/api/booking/${clinic}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store' });
      const result = await response.json();
      if (response.ok && result.confirmed === true && result.clinic === clinic && result.reference === body.requestId) {
        setConfirmation(result); setUncertain(false); retryBody.current = null; track('step', `booked_${clinic}_${visitType}`); return;
      }
      const code = result.error || 'processing';
      if (code === 'payment_expired' && clinic === 'adhd') {
        setPayError('payment_expired_submit'); setPayReady(false); setUncertain(false); retryBody.current = null;
        return;
      }
      setError(code);
      const pending = code === 'processing' || response.status >= 500;
      setUncertain(pending);
      if (!pending) retryBody.current = null;
      if (code === 'slot_taken' || code === 'invalid_slot') { setStart(''); void load(); }
    } catch { setError('processing'); setUncertain(true); }
    finally { setSending(false); }
  }
  // A MOXO test through Maccabi needs a valid referral from the referring physician; the institute checks eligibility from it.
  const moxoReferral = <p className={styles.referralNote}>{p.moxoReferral} <a href={`https://wa.me/972544020043?text=${encodeURIComponent(p.moxoReferralMessage)}`} target="_blank" rel="noopener noreferrer">{p.moxoReferralAction}</a></p>;
  return <div className={styles.page} dir={language === 'en' ? 'ltr' : 'rtl'} lang={language}>
    <header className={styles.header}>
      <a className={styles.brand} href={`${origin}/index.html?lang=${language}`}><img src={`${origin}/assets/institute-logo.jpg`} alt="" width="56" height="56" /><span>{t.institute}<small>MAGIC KIDS INSTITUTE</small></span></a>
      <div className={styles.languages} role="group" aria-label={t.language}>{(['ar', 'he', 'en'] as const).map(lang => <button type="button" key={lang} lang={lang} aria-pressed={language === lang} onClick={() => setLanguage(lang)}>{lang === 'ar' ? 'العربية' : lang === 'he' ? 'עברית' : 'EN'}</button>)}</div>
    </header>
    <main className={styles.main}>
      <aside className={styles.intro}>
        <span className={styles.eyebrow}>{t[clinic]}</span><h1>{t.heading}</h1><p>{t.intro}</p>
        <div className={styles.doctor}><img src={`${origin}/assets/doctor.jpg`} alt={t.doctor} width="80" height="95" /><div><strong>{t.doctor}</strong><span>{t.institute}</span></div></div>
        <div className={styles.address}><span aria-hidden="true">⌖</span> {clinic === 'pediatrics' ? t.addressPediatrics : <a href={INSTITUTE_MAP_URL} target="_blank" rel="noreferrer" style={{ color: 'inherit', textDecoration: 'underline' }}>{t.address} · {t.mapLink}</a>}</div>
        <div className={styles.phoneContacts}>{phoneLinks(styles.phone)}</div>
        <a className={styles.home} href={`${origin}/index.html?lang=${language}`}>{t.home} ↗</a>
      </aside>
      <section className={styles.panel} aria-label={t.available}>
        {!confirmation && <><nav className={styles.clinics} aria-label={t.available}>{(['pediatrics', 'adhd'] as const).map(value => <a key={value} aria-current={value === clinic ? 'page' : undefined} href={`/book/${value}?lang=${language}`}>{t[value]}</a>)}</nav><h2>{t[clinic]}</h2><p className={styles.muted}>{clinic === 'adhd' ? (visitType === 'followup' ? t.followupIntro : t.adhdIntro) : t.pedsIntro}</p></>}
        {!confirmation && clinic === 'pediatrics' && visitType === 'flu' && <div className={styles.notice} role="status"><strong>💉 {t.fluBanner}</strong><p>{t.fluIntro}</p><button type="button" className={styles.linkButton} onClick={() => { setVisitType('assessment'); const u = new URL(window.location.href); u.searchParams.delete('visit'); window.history.replaceState(null, '', u.toString()); }}>{t.fluSwitch}</button></div>}
        {!confirmation && clinic === 'pediatrics' && visitType !== 'flu' && <DoctorRequest key={clinic} language={language} clinic={clinic} />}
        {!confirmation && clinic === 'adhd' && <div className={styles.times} role="group" aria-label={t.visitType}>
          {(['assessment', 'followup'] as const).map(kind => <button key={kind} type="button" disabled={sending || uncertain || payReady || paymentExpired} aria-pressed={visitType === kind} onClick={() => { if (kind === visitType) return; setVisitType(kind); setIntakeReady(false); setCheckedToken(''); setSlots([]); setStart(''); setError(''); setLoading(true); }}>{t[kind]}</button>)}
        </div>}
        {!confirmation && clinic === 'adhd' && !payReady && !paymentExpired && <p className={styles.renewLink}>{t.renewAsk} <a href={`/prescription?lang=${language}`}>{t.renewLink}</a></p>}
        {!confirmation && clinic === 'adhd' && <div className={styles.fundBox}>
          {paymentExpired ? <p role="alert" tabIndex={-1} ref={expiredAlert} className={styles.error}>{expiredBeforePhone}<a className={styles.paymentIntakeLink} href="https://wa.me/972544020043"><bdi dir="ltr">054-402-0043</bdi></a>{expiredAfterPhone}</p> : <>
          {payError && <p role="alert" className={styles.error}>{p.errors[payError] ?? p.errors.invalid_payment}</p>}
          {payReady ? <p className={styles.paidBanner} role="status">✓ {p.paidReady} · {p.funds[fund as Fund]}</p> : <>
            <h3>{p.fundTitle}</h3><p className={styles.muted}>{p.fundHint}</p>
            <div className={styles.fundGrid} role="group" aria-label={p.fundTitle}>{FUNDS.map(f => <button key={f} type="button" disabled={sending || uncertain} aria-pressed={fund === f} onClick={() => { setFund(f); setError(''); track('step', `fund_${f}`); }}>{p.funds[f]}</button>)}</div>
            {fund === 'maccabi' && <div className={styles.fundNote}><p>{p.maccabiNote}</p>
              <label><input type="checkbox" checked={sheli} onChange={e => setSheli(e.target.checked)} />{p.sheli}</label>
              {visitType === 'assessment' && <label><input type="checkbox" checked={moxo} onChange={e => setMoxo(e.target.checked)} />{p.moxoAsk}</label>}
              {visitType === 'assessment' && moxo && <p className={styles.muted}>{p.moxoSheliPrice}{!sheli && ` ${p.moxoMaccabiNote}`}</p>}
              {visitType === 'assessment' && moxo && !sheli && <><fieldset className={styles.moxoStages} disabled={sending || uncertain}><legend>{p.moxoStagesAsk}</legend>
                  {(['both', 'first'] as const).map(option => <label key={option}><input type="radio" name="moxo-stages" checked={moxoStages === option} onChange={() => setMoxoStages(option)} /><span>{option === 'both' ? p.moxoBothPaid : p.moxoFirstPaid}</span></label>)}
                </fieldset></>}
              {visitType === 'assessment' && moxo && moxoReferral}
            </div>}
          </>}</>}
        </div>}
        {!confirmation && needsPayment && <PaymentRequest key={`${fund}-${visitType}`} language={language} visitType={visitType === 'flu' ? 'assessment' : visitType} fund={fund as Exclude<Fund, 'maccabi'>} labels={{ child: t.child, patientId: t.patientId, parent: t.parent, phone: t.phone, institute: t.institute }} cardEnabled={cardEnabled} cardPrices={cardPrices} initialMethod={initialMethod} />}
        {confirmation ? <div className={styles.confirmation} role="status"><span className={styles.check} aria-hidden="true">✓</span><h2>{t.confirmed}</h2><p>{t.saved}</p><div className={styles.receipt}><h3>{confirmation.clinic === 'pediatrics' && visitType === 'flu' ? `${t[confirmation.clinic]} · ${t.flu}` : t[confirmation.clinic]}</h3><strong>{displayDate(confirmation.start)}</strong><b>{displayTime(confirmation.start)}</b><p>{clinic === 'pediatrics' ? t.addressPediatrics : <>{t.address} · <a href={INSTITUTE_MAP_URL} target="_blank" rel="noreferrer">{t.mapLink}</a></>}</p><small>{t.reference}</small><code dir="ltr">{confirmation.reference}</code></div>{confirmation.whatsapp === 'accepted' && <p>{t.whatsappSent}</p>}{confirmation.clinic === 'adhd' && fund === 'maccabi' && visitType === 'assessment' && moxo && moxoReferral}{confirmation.cancellationToken ? <><p>{t.keepCancel}</p><a className={styles.primary} href={`/book/cancel?lang=${language}#id=${confirmation.reference}&token=${confirmation.cancellationToken}${confirmation.clinic === 'adhd' ? '&clinic=adhd' : ''}`}>{t.cancelLink}</a></> : <p>{t.change}</p>}<a className={styles.primary} href={`${origin}/index.html?lang=${language}`}>{t.another}</a></div> : gated ? null : clinic === 'adhd' && visitType === 'assessment' && !intakeReady ? <form onSubmit={event => { event.preventDefault(); const token = extractToken(intakeLink); if (!token) { setError('invalid_intake'); return; } setError(''); setCheckedToken(token); setIntakeAttempt(value => value + 1); }}>
          <div className={styles.intake}>
            <div className={styles.newFileAction}>
              <span>{t.newFamily}</span>
              <a href="/register">{fund === 'maccabi' ? t.openNewFile : t.register}</a>
            </div>
            <p>{t.intakeHint}</p>
            <label>{t.intake}<input value={intakeLink} onChange={event => setIntakeLink(event.target.value)} required maxLength={300} autoComplete="off" dir="ltr" /></label>
          </div>
          {error && <p role="alert" className={styles.error}>{errorText}</p>}
          <button type="submit" disabled={loading} className={styles.primary}>{loading ? t.loading : t.checkIntake}</button>
        </form> : loading ? <p role="status" className={styles.notice}>{t.loading}</p> : unavailable || !slots.length ? <div className={styles.notice}><p role="status">{unavailable ? t.unavailable : t.empty}</p>{unavailable && clinic === 'pediatrics' && <WorkdayRequest language={language} />}<button type="button" onClick={() => void load()}>{t.retry}</button><div className={styles.phoneContacts}>{phoneLinks(styles.phone)}</div></div> : <>
          <h3 className={styles.step}><span>1</span>{t.step1}</h3>
          <div className={styles.calendar}>
            <div className={styles.month}><button type="button" aria-label={t.previous} disabled={monthIndex <= 0 || uncertain || sending} onClick={() => setMonth(months[monthIndex - 1])}>‹</button><strong>{new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(monthStart)}</strong><button type="button" aria-label={t.next} disabled={monthIndex < 0 || monthIndex >= months.length - 1 || uncertain || sending} onClick={() => setMonth(months[monthIndex + 1])}>›</button></div>
            <div className={styles.week}>{Array.from({ length: 7 }, (_, i) => <span key={i}>{new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 8, 6 + i)))}</span>)}</div>
            <div className={styles.days}>{Array.from({ length: monthStart.getUTCDay() }, (_, i) => <span key={`empty-${i}`} />)}{Array.from({ length: monthLength }, (_, i) => {
              const date = `${month}-${String(i + 1).padStart(2, '0')}`;
              return <button type="button" key={date} disabled={!days.includes(date) || uncertain || sending} aria-pressed={day === date} aria-label={displayDate(`${date}T12:00:00Z`)} onClick={() => { setDay(date); setStart(''); setError(''); }}>{i + 1}</button>;
            })}</div>
          </div>
          <h3 className={styles.step}><span>2</span>{t.step2}</h3><p className={styles.muted}>{day ? displayDate(`${day}T12:00:00Z`) : t.chooseDay} · {t.timezone}</p>
          <div className={styles.times}>{times.map(slot => <button type="button" key={slot} disabled={uncertain || sending} aria-pressed={start === slot} onClick={() => { setStart(slot); setError(''); }}>{displayTime(slot)}</button>)}</div>
          <form onSubmit={submit}>
            <h3 className={styles.step}><span>3</span>{t.step3}</h3>
            <fieldset disabled={sending || uncertain} className={styles.fields}>

              <label>{t.child}<input name="childName" required minLength={2} maxLength={100} autoComplete="off" /></label><label>{t.patientId}<input name="childId" type="text" inputMode="numeric" dir="ltr" required minLength={9} maxLength={9} pattern="[0-9]{9}" autoComplete="off" /></label><label>{t.parent}<input name="parentName" required minLength={2} maxLength={100} autoComplete="name" /></label><label>{t.phone}<input name="phone" type="tel" dir="ltr" autoComplete="tel" required minLength={7} maxLength={25} /></label>
              <div className={styles.honeypot} aria-hidden="true"><label>Website<input name="website" tabIndex={-1} autoComplete="off" /></label></div>
              <label className={styles.consent}><input type="checkbox" name="consent" required /><span>{t.consent}</span></label><p className={styles.muted}>{t.noMedical}</p>{clinic === 'pediatrics' && remindersEnabled && <label className={styles.consent}><input type="checkbox" name="reminderConsent" /><span>{t.reminderConsent}</span></label>}
            </fieldset>
            {error && <p role="alert" className={styles.error}>{errorText}</p>}
            {start && <div className={styles.selection}><strong>{t[clinic]}</strong><span>{displayDate(start)} · {displayTime(start)}</span></div>}
            <button type="submit" disabled={!start || sending} className={styles.primary}>{sending ? t.submitting : t.submit}</button>
          </form>
        </>}
        {!confirmation && clinic === 'adhd' && <DoctorRequest key={clinic} language={language} clinic={clinic} />}
      </section>
    </main>
    <footer className={styles.footer}><span>{t.institute} · {clinic === 'pediatrics' ? t.addressPediatrics : <a href={INSTITUTE_MAP_URL} target="_blank" rel="noreferrer">{t.address}</a>}</span><a href="mailto:magickids@magickidsinstitute.com" dir="ltr">magickids@magickidsinstitute.com</a></footer>
  </div>;
}
