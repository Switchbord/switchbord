// Match provider evidence, not operator assertions. The caller must supply a complete list.
const id = (v) => typeof v === "string" && /^[0-9]{1,32}$/.test(v);
// Preserve the raw display for the caller, but never forward an unbounded value
// or trim/truncate malformed evidence into a match.
export const boundedKnownPhoneDisplay = (v) =>
	typeof v === "string" && v.length <= 80 ? v : "";
const digits = (v, requirePlus) => {
	const compact = boundedKnownPhoneDisplay(v)
		.trim()
		.replace(/[\u200e\u200f ()\u00a0\u202f.-]/g, "");
	if (requirePlus && !compact.startsWith("+")) return null;
	const n = compact.replace(/^\+/, "");
	return /^[1-9][0-9]{1,14}$/.test(n) ? n : null;
};
// On any identity read, explicit partial metadata overrides otherwise usable data.
export const hasPartialKnownPhoneEvidence = (body) =>
	(body?.complete !== undefined && body.complete !== true) ||
	["partial", "incomplete", "truncated"].some(
		(key) => body?.[key] !== undefined && body[key] !== false,
	);
export const validKnownPhoneInput = (target) =>
	Boolean(
		id(target?.wabaId) &&
			id(target?.phoneId) &&
			digits(target?.expectedNumber, true),
	);
const isRecord = (v) =>
	v !== null && typeof v === "object" && !Array.isArray(v);

// Null is end-of-list; undefined is malformed. Never parse or follow next.
export function knownPhoneContinuation(paging) {
	if (paging === undefined) return null;
	if (
		!isRecord(paging) ||
		(paging.cursors !== undefined && !isRecord(paging.cursors))
	)
		return undefined;
	const after = paging.cursors?.after;
	if (
		after !== undefined &&
		(typeof after !== "string" ||
			!after ||
			after.length > 2048 ||
			/[^!-~]/.test(after))
	)
		return undefined;
	if (paging.next == null) return null;
	if (typeof paging.next !== "string" || !paging.next.trim()) return undefined;
	return after;
}

export function matchKnownPhone(target, list) {
	if (!validKnownPhoneInput(target)) return "invalid_input";
	if (!id(list?.wabaId) || !Array.isArray(list.phones)) return "incomplete";
	if (list.wabaId !== target.wabaId) return "wrong_waba";
	let found = null;
	for (const row of list.phones) {
		if (!id(row?.id)) return "incomplete";
		if (row.id !== target.phoneId) continue;
		const current = digits(row.displayPhoneNumber, false);
		if (!current || (found && found !== current)) return "incomplete";
		found = current;
	}
	if (!found) return "not_listed";
	return found === digits(target.expectedNumber, true)
		? "match"
		: "number_mismatch";
}
