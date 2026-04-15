"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import type { SettingsOverview } from "@repo/domain";
import { useState } from "react";
import { ProviderSecretsPanel } from "./provider-secrets-panel";
import { useSettingsOverview } from "./settings-context";

export const SettingsProvidersSection = () => {
	const { overview, setOverview } = useSettingsOverview();
	const [currentOverview, setCurrentOverview] = useState(overview);

	const handleOverviewChange = (nextOverview: SettingsOverview) => {
		setOverview(nextOverview);
		setCurrentOverview(nextOverview);
	};

	return (
		<>
			<section className="flex flex-col py-8 first:pt-4 border-b border-border last:border-0 w-full mb-6">
				<div className="mb-6 space-y-1">
					<div className="flex flex-wrap items-center justify-between gap-3">
						<div className="space-y-1">
							<h2 className="text-xl font-semibold tracking-tight">
								WhatsApp provider readiness
							</h2>
							<p className="text-sm text-muted-foreground">
								Connection progress for the workspace-managed provider
								credentials and webhook verification path.
							</p>
						</div>
						<Badge
							variant={
								currentOverview.onboarding.complete ? "secondary" : "outline"
							}
						>
							{currentOverview.onboarding.completedCount}/
							{currentOverview.onboarding.totalCount} complete
						</Badge>
					</div>
				</div>
				<div className="space-y-6 flex flex-col grid gap-3 md:grid-cols-2 xl:grid-cols-3">
					{currentOverview.onboarding.checklist.map((item) => (
						<div
							className="rounded-xl border border-border/70 p-4"
							key={item.id}
						>
							<div className="flex items-center justify-between gap-3">
								<div className="font-medium">{item.label}</div>
								<Badge variant={item.complete ? "secondary" : "outline"}>
									{item.complete ? "done" : "pending"}
								</Badge>
							</div>
							<p className="mt-2 text-sm text-muted-foreground">
								{item.description}
							</p>
						</div>
					))}
				</div>
			</section>

			<ProviderSecretsPanel
				onOverviewChange={handleOverviewChange}
				overview={currentOverview}
			/>
		</>
	);
};
