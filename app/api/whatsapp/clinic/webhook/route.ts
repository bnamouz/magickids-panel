import { NextRequest } from 'next/server';
import { handleLineWebhook } from '@/lib/line-wa/webhook';

/**
 * POST /api/whatsapp/clinic/webhook?key=CLINIC_WA_WEBHOOK_SECRET
 * UltraMsg webhook (message_received + message_create) for the pediatrics clinic number 054-349-6656
 * (CLINIC_ULTRAMSG_INSTANCE_ID). Mode CLINIC_WA_AUTOREPLY (off | shadow | on, default shadow).
 * See docs/line-whatsapp-bots.md. Never forwards messages.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  return handleLineWebhook(req, 'clinic');
}
