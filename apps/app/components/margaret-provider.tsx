"use client";

import { captureException } from "@repo/observability/error";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { Component, type ReactNode, useCallback, useState } from "react";
import { toast } from "sonner";
import type { Locale } from "@/i18n/routing";
import type { WorkspaceInfo } from "@/lib/workspace-context";
import { OperatorSidebar } from "./operator-sidebar";

// PERF: the panel brings `ai`, `@ai-sdk/react` and zod v3 (~239 KB raw). A
// static import put them in the first-load JS of every AppShell page, though
// the panel only matters once an operator opens it. Its chunk loads on the
// first open; `ssr: false` is safe because it renders nothing until then.
const MargaretPanel = dynamic(
	() => import("./ai-assistant/margaret-panel").then((m) => m.MargaretPanel),
	{ ssr: false },
);

// Starts the same chunk download when the operator points at or focuses the
// Margaret button, so the first open rarely waits for it. A failure here is
// reported by the boundary when the panel is opened.
const prefetchMargaretPanel = (): void => {
	import("./ai-assistant/margaret-panel").catch(() => undefined);
};

/**
 * Keeps a failed panel load (a chunk gone after a deploy, a flaky network) or
 * a crash inside the panel from reaching the route's error.tsx, which would
 * replace the whole page.
 */
class MargaretPanelBoundary extends Component<
	{ readonly onError: (error: unknown) => void; readonly children: ReactNode },
	{ readonly failed: boolean }
> {
	state = { failed: false };

	static getDerivedStateFromError() {
		return { failed: true };
	}

	componentDidCatch(error: unknown) {
		this.props.onError(error);
	}

	render() {
		return this.state.failed ? null : this.props.children;
	}
}

interface AppShellClientProps {
	environmentLabel: string;
	currentWorkspace: WorkspaceInfo;
	workspaces: readonly WorkspaceInfo[];
	showGettingStarted: boolean;
	locale?: Locale;
	userDisplayName?: string;
	userEmail?: string | null;
	buildVersion?: string;
	children: React.ReactNode;
}

export function MargaretProvider({
	environmentLabel,
	currentWorkspace,
	workspaces,
	showGettingStarted,
	locale = "en",
	userDisplayName,
	userEmail,
	buildVersion,
	children,
}: AppShellClientProps) {
	const t = useTranslations("sidebar");
	const [isMargaretOpen, setIsMargaretOpen] = useState(false);
	// Mounted on the first open and then kept mounted, so the chat (messages,
	// thread, draft) survives closing and reopening the panel.
	const [hasOpenedMargaret, setHasOpenedMargaret] = useState(false);
	const openMargaret = useCallback(() => {
		setHasOpenedMargaret(true);
		setIsMargaretOpen(true);
	}, []);
	const closeMargaret = useCallback(() => setIsMargaretOpen(false), []);
	// BORD-326: the panel reads the Margaret context store itself. Reading it
	// here re-rendered the whole OperatorSidebar on every context publish.

	// Unmount the failed panel so the next click mounts a fresh boundary and
	// panel. That retries a crash inside the panel. A failed chunk download
	// stays failed until the page reloads (the bundler runtime caches it), so
	// the toast offers a reload.
	const handleMargaretError = useCallback(
		(error: unknown) => {
			setIsMargaretOpen(false);
			setHasOpenedMargaret(false);
			captureException(error, { area: "margaret-panel" });
			toast.error(t("margaretLoadFailed"), {
				action: {
					label: t("margaretReload"),
					onClick: () => window.location.reload(),
				},
			});
		},
		[t],
	);

	return (
		<>
			<OperatorSidebar
				environmentLabel={environmentLabel}
				currentWorkspace={currentWorkspace}
				workspaces={workspaces}
				showGettingStarted={showGettingStarted}
				onMargaretOpen={openMargaret}
				onMargaretPrefetch={prefetchMargaretPanel}
				locale={locale}
				userDisplayName={userDisplayName}
				userEmail={userEmail}
				buildVersion={buildVersion}
			/>
			{children}
			{hasOpenedMargaret ? (
				<MargaretPanelBoundary onError={handleMargaretError}>
					<MargaretPanel isOpen={isMargaretOpen} onClose={closeMargaret} />
				</MargaretPanelBoundary>
			) : null}
		</>
	);
}
