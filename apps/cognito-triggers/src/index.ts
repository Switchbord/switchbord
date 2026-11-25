import { createHandler } from "./handler";
import { createSecretCache, loadSecretFromSecretsManager } from "./secret";

/**
 * Lambda `sb12-cognito-triggers` (nodejs22.x, arm64), handler `index.handler`.
 * One function serves every Cognito trigger of pool `sb12-users`
 * (ADR impl/adr/auth.md §3.6). Env: SB_IDENTITY_ENDPOINT,
 * SB_IDENTITY_SECRET_ARN, SITE_URL.
 */
export const handler = createHandler({
	env: process.env,
	fetch: (input, init) => fetch(input, init),
	now: () => Date.now(),
	secrets: createSecretCache(loadSecretFromSecretsManager),
	log: (line) => console.log(line),
});
