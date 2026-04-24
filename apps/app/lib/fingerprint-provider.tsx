"use client";

import { FingerprintProvider } from "@fingerprint/react";
import type { ReactNode } from "react";

const FP_API_KEY = process.env.NEXT_PUBLIC_FINGERPRINT_API_KEY;

/**
 * Wraps the app with FingerprintJS Pro's React provider.
 *
 * - Only activates when NEXT_PUBLIC_FINGERPRINT_API_KEY is set.
 * - Must be a 'use client' component since FingerprintProvider needs browser APIs.
 * - Renders children passthrough when the key is absent (e.g. local dev without a key).
 */
export const FingerprintProviderWrapper = ({
	children,
}: {
	children: ReactNode;
}) => {
	if (!FP_API_KEY) return <>{children}</>;

	return (
		<FingerprintProvider apiKey={FP_API_KEY} region="eu">
			{children}
		</FingerprintProvider>
	);
};
