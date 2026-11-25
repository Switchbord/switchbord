/**
 * BORD-1112 (ADR §3.7, attack checklist 4 and 5): legacy GoTrue password verification.
 *
 * `verifyLegacyPassword` runs exactly one `bcrypt.compare` per call. When the row has no
 * usable hash it compares against DUMMY_BCRYPT_HASH (cost 10, GoTrue's cost) and reports a
 * mismatch, so "no such user", "not eligible" and "wrong password" cost the same time.
 */
import bcrypt from "bcryptjs";
import type { IdentityUserRow } from "./types";

/**
 * bcrypt (cost 10) of 32 random bytes that were discarded after hashing. No known password
 * matches it, and a match would still be reported as a failure.
 */
export const DUMMY_BCRYPT_HASH =
	"$2b$10$K/MAsemQKMb31gB/0Sno/O5zcMclvfGEVYRQDji.notPKOc8I32fe";

const BCRYPT_RE = /^\$2[aby]\$([0-9]{2})\$[./A-Za-z0-9]{53}$/;
// GoTrue hashes at cost 10. A higher cost would only come from tampered data and could
// push the compare past the trigger's 5 s budget, so such rows are not usable.
const MIN_COST = 4;
const MAX_COST = 12;
const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_NAME_LENGTH = 256;

export const isUsableBcryptHash = (hash: string | null): hash is string => {
	if (hash === null) return false;
	const match = BCRYPT_RE.exec(hash);
	if (match === null) return false;
	const cost = Number(match[1]);
	return cost >= MIN_COST && cost <= MAX_COST;
};

const isTimestamp = (value: string | null): boolean =>
	value !== null && Number.isFinite(Date.parse(value));

export type LegacyEligibility =
	| "eligible"
	| "invalid_id"
	| "no_bcrypt_hash"
	| "unconfirmed"
	| "banned"
	| "deleted";

/**
 * A legacy row may be migrated (or looked up for a password reset) only when it has a
 * bcrypt hash, a confirmed email, no active ban and no soft delete. `banned_until` that is
 * not a past timestamp ('infinity', garbage) counts as banned.
 */
export const legacyEligibility = (
	row: IdentityUserRow,
	nowMs: number,
): LegacyEligibility => {
	if (!UUID_RE.test(row.id)) return "invalid_id";
	if (!isUsableBcryptHash(row.encryptedPassword)) return "no_bcrypt_hash";
	if (!isTimestamp(row.emailConfirmedAt)) return "unconfirmed";
	if (row.deletedAt !== null) return "deleted";
	if (row.bannedUntil !== null && !(Date.parse(row.bannedUntil) <= nowMs)) {
		return "banned";
	}
	return "eligible";
};

/** Exactly one bcrypt compare; `true` only for a real hash that matches. */
export const verifyLegacyPassword = async (
	password: string,
	hash: string | null,
): Promise<boolean> => {
	const usable = isUsableBcryptHash(hash);
	let matched = false;
	try {
		matched = await bcrypt.compare(password, usable ? hash : DUMMY_BCRYPT_HASH);
	} catch {
		matched = false;
	}
	return usable && matched;
};

export type ProfileNames = {
	firstName?: string;
	lastName?: string;
	fullName?: string;
};

const nameOf = (value: unknown): string | undefined => {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 && trimmed.length <= MAX_NAME_LENGTH
		? trimmed
		: undefined;
};

/** `raw_user_meta_data.first_name/last_name/full_name`, omitted when absent or empty. */
export const profileNames = (
	metadata: Readonly<Record<string, unknown>> | null,
): ProfileNames => {
	const names: ProfileNames = {};
	const firstName = nameOf(metadata?.first_name);
	const lastName = nameOf(metadata?.last_name);
	const fullName = nameOf(metadata?.full_name);
	if (firstName !== undefined) names.firstName = firstName;
	if (lastName !== undefined) names.lastName = lastName;
	if (fullName !== undefined) names.fullName = fullName;
	return names;
};
