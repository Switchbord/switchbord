import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

const arcjetKey =
	process.env.ARCJET_KEY?.startsWith("ajkey_") === true
		? process.env.ARCJET_KEY
		: undefined;

export const keys = () =>
	createEnv({
		server: {
			ARCJET_KEY: z.string().startsWith("ajkey_").optional(),
		},
		runtimeEnv: {
			ARCJET_KEY: arcjetKey,
		},
	});
