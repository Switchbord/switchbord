/**
 * Lightweight client-side category heuristic.
 *
 * TODO(BORD-335): replace this with the shared validator in
 * `@repo/whatsapp/template-validator` once that PR lands. Until then we keep a
 * small duplicate here so the editor UI can show an auto-suggest banner
 * without pulling in server-only code.
 */

export type SuggestedCategory = "UTILITY" | "MARKETING" | "AUTHENTICATION";

const AUTH_RE = /\b(code|otp|pin|verify|verification|security)\b/;
const MARKETING_RE =
	/\b(offer|discount|free|sale|promo|save|deal|shop|buy)\b|%/;
const UTILITY_RE =
	/\b(invoice|receipt|confirmation|reminder|booking|appointment|delivery|status)\b/;

export function suggestCategory(body: string): SuggestedCategory {
	const b = body.toLowerCase();
	if (AUTH_RE.test(b)) return "AUTHENTICATION";
	if (MARKETING_RE.test(b)) return "MARKETING";
	if (UTILITY_RE.test(b)) return "UTILITY";
	return "UTILITY";
}
