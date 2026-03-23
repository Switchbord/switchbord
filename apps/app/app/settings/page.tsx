import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { AppShell } from "@/components/app-shell";

const SettingsPage = () => (
	<AppShell
		description="Provider credentials, tenant controls, feature flags, and future operator permissions."
		title="Settings"
	>
		<div className="grid gap-4 lg:grid-cols-2">
			<Card>
				<CardHeader>
					<CardTitle>Provider</CardTitle>
				</CardHeader>
				<CardContent className="space-y-2 text-sm text-muted-foreground">
					<div>WABA ownership: confirmed</div>
					<div>Phone number ownership: confirmed</div>
					<div>Webhook-first architecture: enabled</div>
					<div>Forward-only migration mode: enabled</div>
				</CardContent>
			</Card>
			<Card>
				<CardHeader>
					<CardTitle>Feature Flags</CardTitle>
				</CardHeader>
				<CardContent className="space-y-2 text-sm text-muted-foreground">
					<div>All next-forge-aligned app surfaces default to on.</div>
					<div>
						Additional platform flags should remain additive, not destructive.
					</div>
				</CardContent>
			</Card>
		</div>
	</AppShell>
);

export default SettingsPage;
