import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

export const keys = () =>
	createEnv({
		server: {
			STORAGE_ENDPOINT: z.string().url().optional(),
			STORAGE_ACCESS_KEY: z.string().optional(),
			STORAGE_SECRET_KEY: z.string().optional(),
			STORAGE_REGION: z.string().optional().default("eu-central-1"),
			STORAGE_PUBLIC_URL: z.string().url().optional(),
		},
		runtimeEnv: {
			STORAGE_ENDPOINT: process.env.STORAGE_ENDPOINT?.trim(),
			STORAGE_ACCESS_KEY: process.env.STORAGE_ACCESS_KEY?.trim(),
			STORAGE_SECRET_KEY: process.env.STORAGE_SECRET_KEY?.trim(),
			STORAGE_REGION: process.env.STORAGE_REGION?.trim(),
			STORAGE_PUBLIC_URL: process.env.STORAGE_PUBLIC_URL?.trim(),
		},
	});
