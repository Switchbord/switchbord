// RED stub (BORD-1112 PR C): signatures only, implementation follows the tests.
export const CONFIRMATION_SUBJECT = "";
export const RECOVERY_SUBJECT = "";
export type EmailKind = "confirmation" | "recovery";
export interface EmailInput {
	siteOrigin: string;
	userName: string;
	codeParameter: string;
	next?: string;
}
export const escapeHtml = (_value: string): string => {
	throw new Error("not implemented");
};
export const safeNextPath = (_value: unknown): string | undefined => {
	throw new Error("not implemented");
};
export const renderEmail = (_kind: EmailKind, _input: EmailInput): string => {
	throw new Error("not implemented");
};
