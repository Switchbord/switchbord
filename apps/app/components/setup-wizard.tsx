"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import type { SettingsOverview } from "@repo/domain";
import {
	ArrowRightIcon,
	CheckCircle2Icon,
	CircleIcon,
	MessageSquareMoreIcon,
	Settings2Icon,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { ProviderSecretsPanel } from "./provider-secrets-panel";

export const SetupWizard = ({
	initialOverview,
}: {
	initialOverview: SettingsOverview;
}) => {
	const [overview, setOverview] = useState(initialOverview);

	return (
		<div className="grid gap-4">
			<div className="grid gap-4 xl:grid-cols-[minmax(0,1.2fr)_minmax(280px,0.8fr)]">
				<Card className="border-border/70">
					<CardHeader>
						<div className="flex flex-wrap items-center justify-between gap-3">
							<div className="space-y-1">
								<CardDescription>Readiness</CardDescription>
								<CardTitle>
									{overview.onboarding.completedCount} of{" "}
									{overview.onboarding.totalCount} setup items complete
								</CardTitle>
							</div>
							<Badge
								variant={overview.onboarding.complete ? "secondary" : "outline"}
							>
								{overview.onboarding.complete
									? "Ready for testing"
									: "Setup required"}
							</Badge>
						</div>
						<CardDescription>{overview.onboarding.nextStep}</CardDescription>
					</CardHeader>
					<CardContent className="grid gap-3 md:grid-cols-2">
						{overview.onboarding.checklist.map((item) => (
							<div
								className="flex items-start gap-3 rounded-lg border border-border/70 p-3"
								key={item.id}
							>
								{item.complete ? (
									<CheckCircle2Icon className="mt-0.5 size-4 text-emerald-600" />
								) : (
									<CircleIcon className="mt-0.5 size-4 text-muted-foreground" />
								)}
								<div className="space-y-1">
									<p className="text-sm font-medium">{item.label}</p>
									<p className="text-xs text-muted-foreground">
										{item.description}
									</p>
								</div>
							</div>
						))}
					</CardContent>
				</Card>

				<Card className="border-border/70">
					<CardHeader>
						<CardDescription>Next actions</CardDescription>
						<CardTitle>Keep setup inside the operator app</CardTitle>
					</CardHeader>
					<CardContent className="space-y-3 text-sm text-muted-foreground">
						<div className="rounded-lg border border-border/70 p-3">
							<div className="mb-2 flex items-center gap-2 font-medium text-foreground">
								<Settings2Icon className="size-4" />
								Workspace and channel
							</div>
							<p>
								Review workspace identity, locale, timezone, and channel display
								name in Settings before connecting live traffic.
							</p>
						</div>
						<div className="rounded-lg border border-border/70 p-3">
							<div className="mb-2 flex items-center gap-2 font-medium text-foreground">
								<MessageSquareMoreIcon className="size-4" />
								Inbox readiness
							</div>
							<p>
								Once the checklist is complete, validate the token and open the
								inbox for a controlled send test.
							</p>
						</div>
						<div className="flex flex-wrap gap-2">
							<Button asChild variant="outline">
								<Link href="/settings">
									Open settings
									<ArrowRightIcon data-icon="inline-end" />
								</Link>
							</Button>
							{overview.onboarding.complete ? (
								<Button asChild>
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

			<ProviderSecretsPanel
				mode="setup"
				onOverviewChange={setOverview}
				overview={overview}
			/>
		</div>
	);
};
