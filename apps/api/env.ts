import { keys as auth } from "@repo/auth/keys";
import { keys as core } from "@repo/next-config/keys";
import { keys as observability } from "@repo/observability/keys";
import { createEnv } from "@t3-oss/env-nextjs";

export const env = createEnv({
	extends: [auth(), core(), observability()],
	server: {},
	client: {},
	runtimeEnv: {
		NEXT_PUBLIC_APP_URL:
			process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000",
		NEXT_PUBLIC_WEB_URL:
			process.env.NEXT_PUBLIC_WEB_URL ?? "http://localhost:3001",
		NEXT_PUBLIC_API_URL:
			process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3002",
		NEXT_PUBLIC_DOCS_URL:
			process.env.NEXT_PUBLIC_DOCS_URL ?? "http://localhost:3004",
	},
});
