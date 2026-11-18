// RED stub (BORD-1112 PR C): signatures only, implementation follows the tests.
export interface IdentitySecret {
	hmacSecret: string;
	vercelProtectionBypass?: string;
}
export type SecretStringLoader = (
	secretArn: string,
	signal: AbortSignal,
) => Promise<string>;
export interface SecretCache {
	get(secretArn: string, signal: AbortSignal): Promise<IdentitySecret>;
	invalidate(): void;
}
export const parseIdentitySecret = (_raw: string): IdentitySecret => {
	throw new Error("not implemented");
};
export const createSecretCache = (_load: SecretStringLoader): SecretCache => {
	throw new Error("not implemented");
};
export const loadSecretFromSecretsManager: SecretStringLoader = async () => {
	throw new Error("not implemented");
};
