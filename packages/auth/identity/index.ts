/**
 * BORD-1112 (AUTH wave 3, ADR §3.7, PR D): the identity endpoint ("the server path") the
 * Cognito triggers call. Server-only: it verifies legacy bcrypt hashes.
 */
export type {
	IdentityEnv,
	IdentityHeaders,
	IdentityLogEntry,
	IdentityOp,
	IdentityRequest,
	IdentityResponse,
} from "./handler";
export {
	handleIdentityRequest,
	IDENTITY_MAX_BODY_BYTES,
	isIdentityEndpointEnabled,
	readIdentityBody,
} from "./handler";
export { DUMMY_BCRYPT_HASH } from "./password";
export {
	IDENTITY_MAX_SKEW_SECONDS,
	IDENTITY_SIGNATURE_HEADER,
	IDENTITY_TIMESTAMP_HEADER,
	signIdentityBody,
	verifyIdentitySignature,
} from "./signature";
export type {
	IdentityProvisionInput,
	IdentityProvisionStatus,
	IdentityStore,
	IdentityUserProfile,
	IdentityUserRow,
} from "./types";
