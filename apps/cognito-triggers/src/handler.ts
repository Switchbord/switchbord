// RED stub (BORD-1112 PR C): signatures only, implementation follows the tests.
import type { Env } from "./config";
import type { SecretCache } from "./secret";
import type { CognitoTriggerEvent } from "./types";

export const GENERIC_ERROR_MESSAGE = "Request rejected";
export const IDENTITY_TIMEOUT_MS = 3_500;
export const PROVISION_BUDGET_MS = 1_500;

export interface HandlerDeps {
	env: Env;
	fetch: typeof fetch;
	now: () => number;
	secrets: SecretCache;
	log: (line: string) => void;
}

export const createHandler =
	(_deps: HandlerDeps) =>
	async <E extends CognitoTriggerEvent>(_event: E): Promise<E> => {
		throw new Error("not implemented");
	};
