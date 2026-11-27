const RETRY_CODES = new Set([1, 2, 4, 17, 32, 613, 80007]);
const MAX_DIAGNOSIS_PREFIX = 512;

function explicitProofFailure(message) {
	if (typeof message !== "string") return undefined;
	// Bound work before trimming or stripping the optional Graph code. A cut
	// through a word must not manufacture a diagnosis (e.g. "invalidated").
	const prefix = message.slice(0, MAX_DIAGNOSIS_PREFIX);
	const detail = prefix.trimStart().replace(/^\(#\d+\)\s*/, "");
	const diagnosis =
		/^API calls from the server require an appsecret_proof argument\b/i.exec(
			detail,
		) ??
		/^(invalid|missing) appsecret_proof\b/i.exec(detail) ??
		/^(?:the )?(?:(?:argument|parameter) appsecret_proof|appsecret_proof(?: (?:argument|parameter))?) is (required|missing|invalid)\b/i.exec(
			detail,
		);
	if (
		!diagnosis ||
		(diagnosis[0] === detail && /\w/.test(message.charAt(MAX_DIAGNOSIS_PREFIX)))
	)
		return undefined;
	return diagnosis[1]?.toLowerCase() === "invalid"
		? "appsecret_proof_invalid"
		: "appsecret_proof_required";
}

// Transport/partial evidence takes precedence over the body. Otherwise an
// explicit proof diagnosis is more specific than a generic Graph code.
export function classifyPhoneDiscoveryFailure(httpStatus, metaCode, error) {
	if (httpStatus > 200 && httpStatus < 300) return "incomplete";
	if (httpStatus < 200 || (httpStatus >= 300 && httpStatus < 400))
		return "request_failed";
	if (
		httpStatus === 408 ||
		httpStatus === 429 ||
		httpStatus >= 500 ||
		error?.is_transient === true
	)
		return "retry";
	const proof = explicitProofFailure(error?.message);
	if (proof) return proof;
	if (RETRY_CODES.has(metaCode)) return "retry";
	if (httpStatus === 401 || metaCode === 102 || metaCode === 190)
		return "token_rejected";
	if (
		httpStatus === 403 ||
		metaCode === 10 ||
		(metaCode >= 200 && metaCode <= 299)
	)
		return "access_denied";
	// Code 100 alone is ambiguous, not a diagnosis of missing/invalid proof.
	if (httpStatus === 404 || metaCode === 100) return "waba_unavailable";
	return "request_failed";
}
