/**
 * BORD-326: Small client-only helpers for server-rendered pages that
 * need to publish a `PageContext` to Margaret. Drop the component as a
 * child of a server page — it mounts once and publishes the given kind.
 */
"use client";

import type { PageContext } from "@repo/ai";
import { usePathname, useSearchParams } from "next/navigation";
import { useMemo } from "react";
import { usePublishMargaretContext } from "@/hooks/use-publish-margaret-context";

/** Publisher for the Settings pages — reads the tab from the URL. */
export function SettingsContextPublisher({
	tab: explicitTab,
}: {
	tab?: string;
} = {}) {
	const pathname = usePathname();
	const searchParams = useSearchParams();

	const tab = useMemo(() => {
		if (explicitTab) return explicitTab;
		// /settings/<tab>/... — pick the first segment after /settings.
		const segments = pathname.split("/").filter(Boolean);
		const idx = segments.indexOf("settings");
		if (idx >= 0 && segments[idx + 1]) return segments[idx + 1];
		return searchParams.get("tab") ?? "general";
	}, [explicitTab, pathname, searchParams]);

	usePublishMargaretContext({ kind: "settings", tab });
	return null;
}

/** Publisher for the Setup wizard. */
export function SetupContextPublisher() {
	usePublishMargaretContext({ kind: "setup" });
	return null;
}

/** Publisher for the dashboard / home page. */
export function DashboardContextPublisher() {
	usePublishMargaretContext({ kind: "dashboard" });
	return null;
}

/** Generic "other" publisher — falls back to the current pathname. */
export function OtherPageContextPublisher() {
	const pathname = usePathname();
	usePublishMargaretContext({ kind: "other", pathname } as PageContext);
	return null;
}
