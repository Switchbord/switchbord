"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { Progress } from "@repo/design-system/components/ui/progress";
import type { SettingsOverview } from "@repo/domain";
import {
	ArrowRightIcon,
	CheckCircle2Icon,
	CircleIcon,
	ImageIcon,
	MessageSquareMoreIcon,
	Settings2Icon,
	Zap,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { ProviderSecretsPanel } from "./provider-secrets-panel";
import { WorkspaceLogoUpload } from "./workspace-logo-upload";

export const SetupWizard = ({
	initialOverview,
}: {
	initialOverview: SettingsOverview;
}) => {
	const [overview, setOverview] = useState(initialOverview);
	const { completedCount, totalCount, complete, checklist, nextStep } =
		overview.onboarding;
	const progressPct =
		totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

	return (
		<div className="grid gap-6">
			{/* Readiness header */}
			<div className="grid gap-4 xl:grid-cols-[minmax(0,1.2fr)_minmax(280px,0.8fr)]">
				<Card className="border-border/70">
					<CardHeader className="pb-4">
						<div className="flex flex-wrap items-start justify-between gap-3">
							<div className="space-y-1">
								<CardDescription>Getting started</CardDescription>
								<CardTitle className="text-lg">
									{complete
										? "WhatsApp channel connected"
										: "Connect your WhatsApp channel"}
								</CardTitle>
								{nextStep && !complete ? (
									<CardDescription className="text-sm">
										{nextStep}
									</CardDescription>
								) : null}
							</div>
							{complete ? (
								<div className="flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-sm font-medium text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400">
									<CheckCircle2Icon className="size-4" />
									Ready to send
								</div>
							) : (
								<div className="flex items-center gap-1.5 rounded-full bg-amber-50 px-3 py-1 text-sm font-medium text-amber-700 dark:bg-amber-950/30 dark:text-amber-400">
									<Zap className="size-4" />
									Setup required
								</div>
							)}
						</div>
					</CardHeader>
					<CardContent className="space-y-4">
						{/* Progress bar */}
						<div className="space-y-2">
							<div className="flex items-center justify-between text-xs text-muted-foreground">
								<span>
									{completedCount} of {totalCount} steps complete
								</span>
								<span>{progressPct}%</span>
							</div>
							<Progress className="h-1.5" value={progressPct} />
						</div>

						{/* Checklist */}
						<div className="grid gap-2 md:grid-cols-2">
							{checklist.map((item) => (
								<div
									className={`flex items-start gap-3 rounded-lg border p-3 transition-colors ${
										item.complete
											? "border-emerald-200 bg-emerald-50/50 dark:border-emerald-800 dark:bg-emerald-950/20"
											: "border-border/70 bg-background"
									}`}
									key={item.id}
								>
									{item.complete ? (
										<CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
									) : (
										<CircleIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground/40" />
									)}
									<div className="space-y-0.5">
										<p
											className={`text-sm font-medium ${item.complete ? "text-emerald-900 dark:text-emerald-100" : ""}`}
										>
											{item.label}
										</p>
										<p className="text-xs text-muted-foreground">
											{item.description}
										</p>
									</div>
								</div>
							))}
						</div>
					</CardContent>
				</Card>

				{/* Next actions */}
				<Card className="border-border/70">
					<CardHeader>
						<CardDescription>Next actions</CardDescription>
						<CardTitle className="text-base">
							{complete ? "You&apos;re live" : "Complete setup"}
						</CardTitle>
					</CardHeader>
					<CardContent className="space-y-3 text-sm text-muted-foreground">
						<div className="rounded-lg border border-border/70 p-3">
							<div className="mb-1.5 flex items-center gap-2 font-medium text-foreground">
								<Settings2Icon className="size-4" />
								Workspace &amp; channel
							</div>
							<p>
								Review workspace name, locale, timezone, and channel display
								name in Settings before going live.
							</p>
						</div>
						<div className="rounded-lg border border-border/70 p-3">
							<div className="mb-1.5 flex items-center gap-2 font-medium text-foreground">
								<MessageSquareMoreIcon className="size-4" />
								Inbox readiness
							</div>
							<p>
								Once credentials are saved, validate your token then open the
								inbox for a test send.
							</p>
						</div>
						<div className="flex flex-wrap gap-2 pt-1">
							<Button asChild size="sm" variant="outline">
								<Link href="/settings">
									Settings
									<ArrowRightIcon data-icon="inline-end" />
								</Link>
							</Button>
							{complete ? (
								<Button asChild size="sm">
									<Link href="/inbox">
										Open inbox
										<ArrowRightIcon data-icon="inline-end" />
									</Link>
								</Button>
							) : null}
						</div>
					</CardContent>
				</Card>
			</div>

			{/* Credentials */}
			<ProviderSecretsPanel
				mode="setup"
				onOverviewChange={setOverview}
				overview={overview}
			/>

			{/* Optional: Workspace Logo */}
			<Card className="border-border/70">
				<CardHeader>
					<CardDescription>Branding (optional)</CardDescription>
					<CardTitle className="text-base flex items-center gap-2">
						<ImageIcon className="size-4" />
						Upload your workspace logo
					</CardTitle>
				</CardHeader>
				<CardContent>
					<WorkspaceLogoUpload
						workspaceName={overview.workspace.name}
						size="md"
					/>
				</CardContent>
			</Card>
		</div>
	);
};
