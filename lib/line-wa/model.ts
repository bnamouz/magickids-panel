/** OpenAI calls for the clinic and personal bots. Every failure returns null (the caller then sends nothing). */
import { type ChatMessage, type ClinicModelReply, validateClinicModel } from './clinic';
import { type PersonalClass, validatePersonalClass } from './personal';

async function chatJson(messages: ChatMessage[], maxTokens: number, fetchImpl: typeof fetch): Promise<unknown | null> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return null;
  try {
    const res = await fetchImpl('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: process.env.LINE_WA_MODEL || process.env.INSTITUTE_WA_MODEL || 'gpt-4o-mini', messages, temperature: 0.1, max_tokens: maxTokens, response_format: { type: 'json_object' } }),
      cache: 'no-store', signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return null;
    const data: any = await res.json().catch(() => null);
    return data?.choices?.[0]?.message?.content ?? null;
  } catch { return null; }
}

export async function clinicModelReply(messages: ChatMessage[], fetchImpl: typeof fetch = fetch): Promise<ClinicModelReply | null> {
  const raw = await chatJson(messages, 400, fetchImpl);
  return raw == null ? null : validateClinicModel(raw);
}

export async function classifyPersonal(messages: ChatMessage[], fetchImpl: typeof fetch = fetch): Promise<PersonalClass | null> {
  const raw = await chatJson(messages, 30, fetchImpl);
  return raw == null ? null : validatePersonalClass(raw);
}
