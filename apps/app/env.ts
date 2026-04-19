import { keys as auth } from "@repo/auth/keys";
import { keys as flags } from "@repo/feature-flags/keys";
import { keys as core } from "@repo/next-config/keys";
import { keys as observability } from "@repo/observability/keys";
import { keys as security } from "@repo/security/keys";
import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

export const env = createEnv({
	extends: [auth(), core(), flags(), observability(), security()],
	server: {
		LINEAR_API_KEY: z.string().optional(),
		LINEAR_TEAM_ID: z.string().optional(),
	},
	client: {
		// Optional BCP-47 locale tag used by the i18n `t()` helper.
		// Defaults to 'en' when unset.
		NEXT_PUBLIC_LOCALE: z.string().optional(),
	},
	runtimeEnv: {
		LINEAR_API_KEY: process.env.LINEAR_API_KEY,
		LINEAR_TEAM_ID: process.env.LINEAR_TEAM_ID,
		NEXT_PUBLIC_LOCALE: process.env.NEXT_PUBLIC_LOCALE,
	},
});
