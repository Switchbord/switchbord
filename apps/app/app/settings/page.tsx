import { getRuntimeStatus, getWorkspaceContext } from "@repo/database";
import { Badge } from "@repo/design-system/components/ui/badge";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from "@repo/design-system/components/ui/tabs";
import { providerConstraints } from "@repo/whatsapp";
import { AppShell } from "@/components/app-shell";

const SurfaceCard = ({
	audience,
	description,
	items,
	title,
	tone = "outline",
}: {
	audience: string;
	description: string;
	items: readonly string[];
	title: string;
	tone?: "outline" | "secondary";
}) => (
	<Card className="border-border/70">
		<CardHeader className="gap-3">
			<div className="flex items-center justify-between gap-3">
				<CardTitle className="text-base">{title}</CardTitle>
				<Badge variant={tone}>{audience}</Badge>
			</div>
			<CardDescription>{description}</CardDescription>
		</CardHeader>
		<CardContent>
			<ul className="flex flex-col gap-2 text-sm text-muted-foreground">
				{items.map((item) => (
					<li key={item}>{item}</li>
				))}
			</ul>
		</CardContent>
	</Card>
);

const SettingsPage = async () => {
	const [runtimeStatus, workspaceContext] = await Promise.all([
		getRuntimeStatus(),
		getWorkspaceContext(),
	]);

	return (
		<AppShell
			description="Runtime ownership, developer-facing platform surfaces, rollout posture, and credential hierarchy."
			runtimeStatus={runtimeStatus}
			workspaceContext={workspaceContext}
			title="Settings"
		>
			<div className="grid gap-4 lg:grid-cols-3">
				<Card className="border-border/70">
					<CardHeader>
						<CardDescription>Workspace</CardDescription>
						<CardTitle>{workspaceContext.name}</CardTitle>
					</CardHeader>
					<CardContent className="space-y-2 text-sm text-muted-foreground">
						<div>Slug: {workspaceContext.slug}</div>
						<div>Locale: {workspaceContext.locale}</div>
						<div>Timezone: {workspaceContext.timezone}</div>
					</CardContent>
				</Card>
				<Card className="border-border/70">
					<CardHeader>
						<CardDescription>Runtime</CardDescription>
						<CardTitle>{runtimeStatus.environment}</CardTitle>
					</CardHeader>
					<CardContent className="space-y-2 text-sm text-muted-foreground">
						<div>Mode: {runtimeStatus.webhookMode}</div>
						<div>Build: {runtimeStatus.buildVersion}</div>
						<div>Queue backlog: {runtimeStatus.queueBacklog}</div>
					</CardContent>
				</Card>
				<Card className="border-border/70">
					<CardHeader>
						<CardDescription>Provider envelope</CardDescription>
						<CardTitle>Meta WhatsApp Cloud</CardTitle>
					</CardHeader>
					<CardContent className="space-y-2 text-sm text-muted-foreground">
						<div>API version: {providerConstraints.apiVersion}</div>
						<div>
							Service window: {providerConstraints.serviceWindowHours} hours
						</div>
						<div>
							Default throughput:{" "}
							{providerConstraints.defaultThroughputMessagesPerSecond} mps
						</div>
					</CardContent>
				</Card>
			</div>

			<Tabs className="gap-4" defaultValue="developer">
				<TabsList className="grid w-full grid-cols-3 lg:w-fit">
					<TabsTrigger value="developer">Developer surface</TabsTrigger>
					<TabsTrigger value="platform">Platform controls</TabsTrigger>
					<TabsTrigger value="rollout">Rollout posture</TabsTrigger>
				</TabsList>

				<TabsContent value="developer">
					<div className="grid gap-4 lg:grid-cols-2">
						<SurfaceCard
							audience="Control"
							description="State-changing application surface for workspace administration and automation."
							items={[
								"Provision channels, templates, journeys, campaigns, and workspace members.",
								"Own feature flags, webhook endpoints, provider configuration, and future permissions.",
								"Remain the only supported surface for mutating platform configuration.",
							]}
							title="Management API"
						/>
						<SurfaceCard
							audience="Read-oriented"
							description="Developer-facing data access for conversations, deliveries, diagnostics, and reporting."
							items={[
								"Expose conversations, contacts, delivery ledgers, runtime metrics, and audit history.",
								"Prefer stable read contracts and pagination over hidden operator-only joins.",
								"Stay safe to automate without granting config mutation powers.",
							]}
							title="Data API"
							tone="secondary"
						/>
						<SurfaceCard
							audience="Ingress"
							description="Webhook contracts that let external systems push events into the platform."
							items={[
								"Meta status and inbound-message webhooks remain first-class runtime inputs.",
								"Compatibility and partner trigger surfaces stay explicit instead of being hidden inside CRM glue.",
								"Replay, dedupe, and dead-letter behavior should be inspectable from the operator surface.",
							]}
							title="Webhook contracts"
						/>
						<SurfaceCard
							audience="Secrets"
							description="Credential hierarchy should separate browser-safe usage from privileged automation."
							items={[
								"Publishable keys belong to browser and session bootstrap flows only.",
								"Server secrets own provider dispatch, admin tasks, and background workers.",
								"Webhook verification secrets and provider tokens should stay isolated from product UI credentials.",
							]}
							title="Key taxonomy"
							tone="secondary"
						/>
					</div>
				</TabsContent>

				<TabsContent value="platform">
					<div className="grid gap-4 lg:grid-cols-2">
						<SurfaceCard
							audience="Operator"
							description="Product controls visible to workspace operators and admins."
							items={[
								"Inbox, contacts, templates, campaigns, journeys, operations, and runtime stay grouped by operator intent.",
								"Settings should expose environment context, rollout switches, and integration posture without leaking secrets.",
								"Future work should add members, API keys, webhooks, and SDK docs here instead of scattering them across docs-only pages.",
							]}
							title="Operator controls"
						/>
						<SurfaceCard
							audience="Integrations"
							description="External systems should be able to reason about the platform in a predictable way."
							items={[
								"Compatibility routes preserve current CRM flows while internals evolve.",
								"Provider-backed runtime state should remain inspectable before campaigns and advanced builders expand.",
								"Workspace customization belongs in typed models before graphical editors start writing complex payloads.",
							]}
							title="Integration posture"
							tone="secondary"
						/>
					</div>
				</TabsContent>

				<TabsContent value="rollout">
					<div className="grid gap-4 lg:grid-cols-2">
						<SurfaceCard
							audience="Safety"
							description="Release posture for staged cutover away from Charles."
							items={[
								"Forward-only migration remains the baseline operational stance.",
								"Runtime-safe feature flags should gate destructive or incomplete surfaces across app, API, and worker.",
								"Compatibility stability and replayability stay ahead of broad campaign or journey expansion.",
							]}
							title="Release discipline"
						/>
						<SurfaceCard
							audience="Delivery"
							description="What matters most before public contributor and partner expansion."
							items={[
								"Durable runtime ownership, auth hardening, and provider truth outrank aesthetic polish.",
								"Developer-facing information architecture should reduce ambiguity about keys, APIs, and webhook roles.",
								"Documentation and product UI should tell the same story about how the platform is operated.",
							]}
							title="Current priority posture"
							tone="secondary"
						/>
					</div>
				</TabsContent>
			</Tabs>
		</AppShell>
	);
};

export default SettingsPage;
