"use client";

import type { PropsWithChildren } from "react";

type AuthProviderProperties = PropsWithChildren<{
	readonly privacyUrl?: string;
	readonly termsUrl?: string;
	readonly helpUrl?: string;
}>;

export const AuthProvider = ({ children }: AuthProviderProperties) => {
	return children;
};
