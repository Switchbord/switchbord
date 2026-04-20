"use client";

import { EmptyState } from "@repo/design-system/components/empty-state";
import { Button } from "@repo/design-system/components/ui/button";
import { CopyIcon, WebhookIcon } from "lucide-react";
import { useState } from "react";
import { useSettingsOverview } from "./settings-context";

export const SettingsDevelopersSection = () => {
	const { overview } = useSettingsOverview();
	const [copied, setCopied] = useState(false);

	const webhookEndpoint = overview.developer.endpoints.find(
		(e) => e.kind === "webhook",
	);

	const copyToClipboard = async (value: string) => {
		await navigator.clipboard.writeText(value);
		setCopied(true);
		window.setTimeout(() => setCopied(false), 1500);
	};

	return (
		<div className="flex flex-col gap-8 max-w-2xl">
			{/* Webhook endpoint */}
			{webhookEndpoint ? (
				<section className="flex flex-col gap-3">
					<div className="space-y-1">
						<h2 className="text-xl font-semibold tracking-tight">
							Webhook endpoint
						</h2>
						<p className="text-sm text-muted-foreground">
							Paste this URL into your Meta app dashboard as the WhatsApp
							webhook callback URL.
						</p>
					</div>
					<div className="flex items-center gap-2 rounded-lg border border-border/70 bg-muted/60 px-3 py-2">
						<code className="flex-1 font-mono text-xs text-muted-foreground break-all">
							{webhookEndpoint.url}
						</code>
						<Button
							onClick={() => void copyToClipboard(webhookEndpoint.url)}
							size="sm"
							variant="outline"
						>
							<CopyIcon data-icon="inline-start" />
							{copied ? "Copied" : "Copy"}
						</Button>
					</div>
				</section>
			) : (
				<EmptyState
					icon={WebhookIcon}
					title="No webhook endpoint"
					description="A webhook endpoint will appear here once your workspace is configured for WhatsApp integration."
				/>
			)}

			{/* API keys — managed on the dedicated page */}
			<section className="flex flex-col gap-3">
				<div className="space-y-1">
					<h2 className="text-xl font-semibold tracking-tight">API keys</h2>
					<p className="text-sm text-muted-foreground">
						Manage API keys for programmatic access to the Switchbord API on the{" "}
						<a
							className="underline underline-offset-2 hover:text-foreground transition-colors"
							href="/settings/integrations/api-keys"
						>
							API keys
						</a>{" "}
						settings page.
					</p>
				</div>
			</section>
		</div>
	);
};
