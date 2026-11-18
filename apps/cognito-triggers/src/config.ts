// RED stub (BORD-1112 PR C): signatures only, implementation follows the tests.
export type Env = Readonly<Record<string, string | undefined>>;
export class ConfigError extends Error {}
export interface IdentityConfig {
	endpoint: string;
	secretArn: string;
}
export const getSiteOrigin = (_env: Env): string => {
	throw new Error("not implemented");
};
export const getIdentityConfig = (_env: Env): IdentityConfig => {
	throw new Error("not implemented");
};
