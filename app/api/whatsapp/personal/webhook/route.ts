import { NextRequest } from 'next/server';
import { handleLineWebhook } from '@/lib/line-wa/webhook';

/**
 * POST /api/whatsapp/personal/webhook?key=PERSONAL_WA_WEBHOOK_SECRET
 * UltraMsg webhook (message_received + message_create) for the owner's personal number 050-995-5137
 * (ULTRAMSG_INSTANCE_ID). Mode PERSONAL_WA_AUTOREPLY (off | shadow | on, default shadow).
 * Friends and family never get a reply. See docs/line-whatsapp-bots.md. Never forwards messages.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  return handleLineWebhook(req, 'personal');
}
