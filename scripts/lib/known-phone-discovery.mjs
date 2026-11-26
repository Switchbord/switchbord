import {
	hasPartialKnownPhoneEvidence,
	knownPhoneContinuation,
	matchKnownPhone,
	validKnownPhoneInput,
} from "../../packages/whatsapp/known-phone.mjs";

const fields = "id,display_phone_number";
// Same traversal limits as the welcome phone picker. The injected GET owns
// the exact host/version, redirect refusal, byte cap and transport deadlines.
const MAX_PAGES = 16;
const MAX_ROWS = 1_000;
const RETRY_CODES = new Set([1, 2, 4, 17, 32, 613, 80007]);

const record = (value) =>
	value !== null && typeof value === "object" && !Array.isArray(value);
const phone = (row) => ({
	id: row?.id,
	displayPhoneNumber: row?.display_phone_number,
});

const integer = (value, min, max) =>
	Number.isInteger(value) && value >= min && value <= max;

function classify(httpStatus, metaCode, transient) {
	// Non-200 success (notably 206) isn't evidence of a complete response.
	// A redirect, even one with an error payload, must not prompt a probe.
	if (httpStatus > 200 && httpStatus < 300) return "incomplete";
	if (httpStatus < 200 || (httpStatus >= 300 && httpStatus < 400))
		return "request_failed";
	if (
		httpStatus >= 500 ||
		httpStatus === 408 ||
		httpStatus === 429 ||
		transient ||
		RETRY_CODES.has(metaCode)
	)
		return "retry";
	if (httpStatus === 401 || metaCode === 102 || metaCode === 190)
		return "token_rejected";
	if (httpStatus === 403 || metaCode === 10 || integer(metaCode, 200, 299))
		return "access_denied";
	if (httpStatus === 404 || metaCode === 100) return "waba_unavailable";
	return "request_failed";
}

async function read(get, path, params) {
	let response;
	try {
		response = await get(path, params);
	} catch (error) {
		const timeout =
			error?.name === "AbortError" || error?.name === "TimeoutError";
		return { failure: { status: timeout ? "retry" : "request_failed" } };
	}
	if (!integer(response?.status, 100, 599))
		return { failure: { status: "request_failed" } };
	const { status: httpStatus, body } = response;
	if (httpStatus === 200) {
		if (hasPartialKnownPhoneEvidence(body))
			return { failure: { status: "incomplete" } };
		if (!(record(body) && Object.hasOwn(body, "error"))) return { body };
	}
	const error = record(body?.error) ? body.error : undefined;
	const diagnostics = { httpStatus };
	if (integer(error?.code, 1, 9_999_999)) diagnostics.metaCode = error.code;
	if (integer(error?.error_subcode, 1, 9_999_999))
		diagnostics.metaSubcode = error.error_subcode;
	return {
		failure: {
			status: classify(
				httpStatus,
				diagnostics.metaCode,
				error?.is_transient === true,
			),
			diagnostics,
		},
	};
}

async function probePhone(target, get) {
	const { body } = await read(get, target.phoneId, { fields });
	if (!record(body) || body.id !== target.phoneId) return "unavailable";
	// Reuse the identity comparison, not its membership interpretation. The
	// caller keeps the original edge failure and its diagnostics unchanged.
	const comparison = matchKnownPhone(target, {
		wabaId: target.wabaId,
		phones: [phone(body)],
	});
	if (comparison === "match") return "readable_phone_only";
	if (comparison === "number_mismatch") return "number_mismatch";
	return "unavailable";
}

/**
 * @param {{wabaId: string, phoneId: string, expectedNumber: string}} input
 * @param {(path: string, params: {fields: string, after?: string}) => Promise<{status: number, body: unknown}>} get
 */
export async function checkKnownPhone(input, get) {
	const { wabaId, phoneId, expectedNumber } = input ?? {};
	const target = { wabaId, phoneId, expectedNumber };
	if (!validKnownPhoneInput(target)) return { status: "invalid_input" };

	const path = `${wabaId}/phone_numbers`;
	const seen = new Set();
	let priorTargetPhone;
	let after;
	let rowCount = 0;
	for (let page = 1; page <= MAX_PAGES; page++) {
		const { body, failure } = await read(
			get,
			path,
			after === undefined ? { fields } : { fields, after },
		);
		if (failure) {
			if (page > 1) return { ...failure, status: "incomplete" };
			if (
				failure.status === "access_denied" ||
				failure.status === "waba_unavailable"
			) {
				return { ...failure, phoneProbe: await probePhone(target, get) };
			}
			return failure;
		}
		if (!record(body) || !Array.isArray(body.data))
			return { status: "incomplete" };
		rowCount += body.data.length;
		if (rowCount > MAX_ROWS) return { status: "incomplete" };

		// The matcher rejects conflicting target rows. Including one previously
		// validated target row detects cross-page conflicts without keeping a list.
		const phones = body.data.map(phone);
		const status = matchKnownPhone(target, {
			wabaId,
			phones: priorTargetPhone ? [priorTargetPhone, ...phones] : phones,
		});
		if (!["match", "number_mismatch", "not_listed"].includes(status))
			return { status: "incomplete" };
		after = knownPhoneContinuation(body.paging);
		if (after === null) return { status };
		if (after === undefined || seen.has(after)) return { status: "incomplete" };
		seen.add(after);
		priorTargetPhone ??= phones.find((entry) => entry.id === phoneId);
	}
	return { status: "incomplete" };
}
