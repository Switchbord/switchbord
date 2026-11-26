export type KnownPhoneTarget = {
	wabaId: string;
	phoneId: string;
	expectedNumber: string;
};
export type KnownPhoneMatch =
	| "match"
	| "invalid_input"
	| "wrong_waba"
	| "not_listed"
	| "number_mismatch"
	| "incomplete";
export function boundedKnownPhoneDisplay(value: unknown): string;
export function hasPartialKnownPhoneEvidence(body: unknown): boolean;
export function validKnownPhoneInput(
	target: unknown,
): target is KnownPhoneTarget;
export function knownPhoneContinuation(
	paging: unknown,
): string | null | undefined;
export function matchKnownPhone(
	target: unknown,
	list: unknown,
): KnownPhoneMatch;
