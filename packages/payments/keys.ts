import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

export const keys = () =>
	createEnv({
		server: {
			STRIPE_SECRET_KEY: z.string().startsWith("sk_").optional(),
			STRIPE_WEBHOOK_SECRET: z.string().startsWith("whsec_").optional(),
			STRIPE_DEFAULT_PRICE_ID: z.string().startsWith("price_").optional(),
			STRIPE_BILLING_PORTAL_CONFIGURATION_ID: z
				.string()
				.startsWith("bpc_")
				.optional(),
		},
		runtimeEnv: {
			STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
			STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
			STRIPE_DEFAULT_PRICE_ID: process.env.STRIPE_DEFAULT_PRICE_ID,
			STRIPE_BILLING_PORTAL_CONFIGURATION_ID:
				process.env.STRIPE_BILLING_PORTAL_CONFIGURATION_ID,
		},
	});
