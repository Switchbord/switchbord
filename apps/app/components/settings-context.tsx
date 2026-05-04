"use client";

import type { SettingsOverview, WorkspaceMemberRole } from "@repo/domain";
import { createContext, useCallback, useContext, useState } from "react";

interface SettingsContextValue {
	overview: SettingsOverview;
	currentRole: WorkspaceMemberRole | null;
	currentUserId: string | null;
	runtimeProviderApiVersion: string;
	setOverview: (
		overview:
			| SettingsOverview
			| ((current: SettingsOverview) => SettingsOverview),
	) => void;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

export const SettingsOverviewProvider = ({
	overview: initialOverview,
	currentRole,
	currentUserId,
	runtimeProviderApiVersion,
	children,
}: Omit<SettingsContextValue, "setOverview"> & {
	children: React.ReactNode;
}) => {
	const [overview, setOverviewState] = useState(initialOverview);

	const setOverview = useCallback(
		(
			next:
				| SettingsOverview
				| ((current: SettingsOverview) => SettingsOverview),
		) => {
			setOverviewState(next);
		},
		[],
	);

	return (
		<SettingsContext.Provider
			value={{
				overview,
				currentRole,
				currentUserId,
				runtimeProviderApiVersion,
				setOverview,
			}}
		>
			{children}
		</SettingsContext.Provider>
	);
};

export const useSettingsOverview = () => {
	const ctx = useContext(SettingsContext);
	if (!ctx)
		throw new Error(
			"useSettingsOverview must be used within SettingsOverviewProvider",
		);
	return ctx;
};
