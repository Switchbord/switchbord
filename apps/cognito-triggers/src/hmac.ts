// RED stub (BORD-1112 PR C): signatures only, implementation follows the tests.
export const IDENTITY_TIMESTAMP_HEADER = "x-sb-identity-timestamp";
export const IDENTITY_SIGNATURE_HEADER = "x-sb-identity-signature";
export const signIdentityRequest = (
	_secret: string,
	_timestamp: number,
	_rawBody: string,
): string => {
	throw new Error("not implemented");
};
