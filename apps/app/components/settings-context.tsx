"use client";

import { createContext, useContext } from "react";
import type { SettingsOverview, WorkspaceMemberRole } from "@repo/domain";

interface SettingsContextValue {
	overview: SettingsOverview;
	currentRole: WorkspaceMemberRole | null;
	runtimeProviderApiVersion: string;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

export const SettingsOverviewProvider = ({
	overview,
	currentRole,
	runtimeProviderApiVersion,
	children,
}: SettingsContextValue & { children: React.ReactNode }) => (
	<SettingsContext.Provider
		value={{ overview, currentRole, runtimeProviderApiVersion }}
	>
		{children}
	</SettingsContext.Provider>
);

export const useSettingsOverview = () => {
	const ctx = useContext(SettingsContext);
	if (!ctx)
		throw new Error(
			"useSettingsOverview must be used within SettingsOverviewProvider",
		);
	return ctx;
};
