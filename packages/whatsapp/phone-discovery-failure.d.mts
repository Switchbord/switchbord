export function classifyPhoneDiscoveryFailure(
	httpStatus: number,
	metaCode: number | undefined,
	error: { message?: unknown; is_transient?: unknown } | undefined,
):
	| "incomplete"
	| "request_failed"
	| "retry"
	| "appsecret_proof_required"
	| "appsecret_proof_invalid"
	| "token_rejected"
	| "access_denied"
	| "waba_unavailable";
