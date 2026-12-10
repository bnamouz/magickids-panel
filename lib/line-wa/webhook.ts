import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { instanceMatches, parseEvent, secretMatches } from '@/lib/institute-wa/guards';
import { transcribeVoice } from '@/lib/institute-wa/reply';
import { sendFromSender } from '@/lib/whatsapp-clinic';
import { type Line, LINE_INFO, readLineConfig } from './guards';
import { processLineEvent, type LineDeps } from './process';
import { lineStore, loadApprovedFaq } from './store';
import { clinicModelReply, classifyPersonal } from './model';

const ok = (extra: Record<string, unknown> = {}) => NextResponse.json({ ok: true, ...extra }, { headers: { 'Cache-Control': 'no-store' } });

/** Vercel's request-context waitUntil (same mechanism as @vercel/functions); null when unavailable. */
function waitUntil(task: Promise<unknown>): boolean {
  const ctx = (globalThis as any)[Symbol.for('@vercel/request-context')]?.get?.();
  if (typeof ctx?.waitUntil !== 'function') return false;
  ctx.waitUntil(task);
  return true;
}

/**
 * Shared UltraMsg webhook handler for the clinic and personal lines.
 * Auth: ?key=<LINE>_WA_WEBHOOK_SECRET (constant time) and the payload instanceId must match this line's instance.
 * Replies only through this line's own verified sender (sendFromSender checks the provider identity). Never forwards.
 */
export async function handleLineWebhook(req: NextRequest, line: Line) {
  const info = LINE_INFO[line];
  if (!secretMatches(req.nextUrl.searchParams.get('key'), process.env[`${info.env}_WEBHOOK_SECRET`])) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  const payload = await req.json().catch(() => null);
  if (!payload || !instanceMatches(payload.instanceId ?? payload.instance_id, process.env[info.instanceEnv])) {
    return NextResponse.json({ ok: false }, { status: 403 });
  }
  const event = parseEvent(payload);
  if (!event) return ok({ ignored: 'invalid' });
  const config = readLineConfig(line);
  const db = getSupabaseAdmin();
  const sender = line === 'clinic' ? 'clinic' : 'doctor';

  const deps: LineDeps = {
    line, config, store: lineStore(db, line),
    send: ({ toPhone, body, referenceId }) => sendFromSender(sender, { toPhone, body, referenceId }),
    transcribe: (url) => transcribeVoice(url),
    ownerTask: async ({ title, callerName, callerPhone }) => {
      const { createNourTask } = await import('@/lib/google-calendar-nour');
      const r = await createNourTask({ title, notes: 'נוצר מבוט הוואטסאפ. פרטי הבקשה בתיבת הפניות בפאנל.', callerName, callerPhone });
      return { taskId: r.taskId ?? null };
    },
    ...(line === 'clinic' ? {
      clinicModel: (messages) => clinicModelReply(messages),
      faq: () => loadApprovedFaq(db, 'clinic'),
      slots: async () => { const { getSlots } = await import('@/lib/booking/server'); return getSlots('pediatrics'); },
      overrides: async () => { const { loadOverrides } = await import('@/lib/booking/overrides'); return loadOverrides('pediatrics', undefined, 8); },
    } : {
      personalClassifier: (messages) => classifyPersonal(messages),
    }),
  };

  const task = processLineEvent(event, deps).then((outcome) => {
    console.log(`[${line}-wa]`, JSON.stringify({ action: outcome.action, reason: outcome.reason, mode: config.mode }));
    return outcome;
  }).catch((err) => {
    // No message bodies or phone numbers in logs.
    console.error(`[${line}-wa] processing_failed`, err instanceof Error ? err.message : 'unknown');
    return { action: 'error' };
  });
  if (waitUntil(task)) return ok({ queued: true });
  const outcome = await task;
  return ok({ action: outcome.action });
}
