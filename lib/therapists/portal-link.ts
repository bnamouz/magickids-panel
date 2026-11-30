import { portalLink } from './server';
import { slugForTherapist } from './parent-booking';
import type { Therapist } from './schema';
/** The therapist's personal portal link (the booking-page portal when she has one). */
export async function therapistPortalLink(t: Therapist) {
  const slug = await slugForTherapist(t.id).catch(() => null), base = portalLink(t);
  return slug ? `${base.split('/therapist#')[0]}/therapist/${slug}#${base.split('#')[1]}` : base;
}
