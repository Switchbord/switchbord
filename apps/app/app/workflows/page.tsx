import { listWorkflowDefinitions } from "@repo/database";
import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import {
	CalendarClockIcon,
	HistoryIcon,
	ListChecksIcon,
	MessageSquareIcon,
	MousePointerClickIcon,
	SendIcon,
	TagsIcon,
	WebhookIcon,
	WorkflowIcon,
} from "lucide-react";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { AppShell } from "@/components/app-shell";
import { formatDate } from "@/lib/format-date";
import {
	getRequestAuth,
	getRequestOperatorAccess,
	preloadAppShellForPage,
} from "@/lib/request-scope";

export const metadata: Metadata = { title: "Workflows" };

const triggerCards = [
	{ key: "inboundWebhook", statusKey: "available", icon: WebhookIcon },
	{
		key: "operatorButton",
		statusKey: "comingSoon",
		icon: MousePointerClickIcon,
	},
	{ key: "messageEvent", statusKey: "comingSoon", icon: MessageSquareIcon },
	{ key: "schedule", statusKey: "comingSoon", icon: CalendarClockIcon },
] as const;

const actionCards = [
	{ key: "sendTemplate", icon: SendIcon },
	{ key: "routeReview", icon: TagsIcon },
	{ key: "runHistory", icon: HistoryIcon },
] as const;

type WorkflowDefinitionListItem = {
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly status: "draft" | "active" | "paused" | "archived";
	readonly triggerType:
		| "webhook"
		| "call_missed"
		| "button"
		| "message_event"
		| "schedule"
		| "manual";
	readonly createdAt: string;
	readonly actionSummary: {
		readonly labels: readonly string[];
	};
};

// BORD-1097: auth and access come from the request memo, shared with AppShell.
const resolveWorkflowsAccess = async () => {
	const authState = await getRequestAuth();
	if (!authState.userId) {
		redirect("/sign-in" as Route);
	}

	const access = await getRequestOperatorAccess({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
		userMetadata: authState.user?.user_metadata as Record<string, unknown>,
	});

	if (access.status === "no_workspace") {
		redirect("/create-workspace" as Route);
	}
	if (access.status !== "active" || !access.workspace) {
		redirect("/pending-access?reason=pending" as Route);
	}

	preloadAppShellForPage({
		workspaceId: access.workspace.id,
		userId: authState.userId,
		email: authState.user?.email ?? null,
	});

	return {
		...access,
		workspace: access.workspace,
	};
};

const WorkflowDefinitionCard = ({
	workflow,
	statusLabel,
	triggerLabel,
	createdLabel,
	actionFallback,
}: {
	readonly workflow: WorkflowDefinitionListItem;
	readonly statusLabel: string;
	readonly triggerLabel: string;
	readonly createdLabel: string;
	readonly actionFallback: string;
}) => {
	const actionLabels = workflow.actionSummary.labels.slice(0, 3);
	return (
		<Card className="border-border/70">
			<CardHeader className="space-y-3">
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div className="min-w-0 space-y-1">
						<CardTitle className="truncate text-base">
							{workflow.name}
						</CardTitle>
						<CardDescription>
							{workflow.description || createdLabel}
						</CardDescription>
					</div>
					<div className="flex flex-wrap gap-2">
						<Badge
							variant={workflow.status === "active" ? "secondary" : "outline"}
						>
							{statusLabel}
						</Badge>
						<Badge variant="outline">{triggerLabel}</Badge>
					</div>
				</div>
			</CardHeader>
			<CardContent className="space-y-3">
				<div className="flex flex-wrap gap-2">
					{actionLabels.length === 0 ? (
						<Badge variant="outline">{actionFallback}</Badge>
					) : (
						actionLabels.map((label) => (
							<Badge key={label} variant="outline">
								{label}
							</Badge>
						))
					)}
				</div>
				<p className="text-xs text-muted-foreground">{createdLabel}</p>
			</CardContent>
		</Card>
	);
};

export default async function WorkflowsPage() {
	const [access, t] = await Promise.all([
		resolveWorkflowsAccess(),
		getTranslations("workflows"),
	]);
	const workflows = await listWorkflowDefinitions({
		workspaceId: access.workspace.id,
		limit: 50,
	});
	const statusLabelFor = (status: WorkflowDefinitionListItem["status"]) => {
		switch (status) {
			case "active":
				return t("definitionStatus.active");
			case "paused":
				return t("definitionStatus.paused");
			case "archived":
				return t("definitionStatus.archived");
			default:
				return t("definitionStatus.draft");
		}
	};
	const triggerLabelFor = (
		triggerType: WorkflowDefinitionListItem["triggerType"],
	) => {
		switch (triggerType) {
			case "call_missed":
				return t("triggerTypes.call_missed");
			case "button":
				return t("triggerTypes.button");
			case "message_event":
				return t("triggerTypes.message_event");
			case "schedule":
				return t("triggerTypes.schedule");
			case "manual":
				return t("triggerTypes.manual");
			default:
				return t("triggerTypes.webhook");
		}
	};

	return (
		<AppShell
			description={t("description")}
			title={t("title")}
			actions={
				<Button asChild>
					<Link href={"/workflows/new" as Route}>
						<WorkflowIcon data-icon="inline-start" />
						{t("actions.plan")}
					</Link>
				</Button>
			}
		>
			<div className="grid gap-6">
				<Card className="border-border/70 bg-card/95">
					<CardHeader className="gap-4">
						<div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
							<div className="max-w-3xl space-y-3">
								<Badge variant="secondary" className="w-fit">
									{t("hero.badge")}
								</Badge>
								<CardTitle className="text-2xl">{t("hero.title")}</CardTitle>
								<CardDescription className="text-base">
									{t("hero.description")}
								</CardDescription>
							</div>
						</div>
					</CardHeader>
				</Card>

				<section className="grid gap-4">
					<div className="space-y-1">
						<h2 className="text-lg font-semibold">{t("triggers.title")}</h2>
						<p className="text-sm text-muted-foreground">
							{t("triggers.description")}
						</p>
					</div>
					<div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
						{triggerCards.map((trigger) => {
							const Icon = trigger.icon;
							return (
								<Card className="border-border/70" key={trigger.key}>
									<CardHeader className="space-y-3">
										<div className="flex items-center justify-between gap-3">
											<div className="rounded-lg border border-border/70 bg-muted/40 p-2">
												<Icon className="size-4 text-foreground" />
											</div>
											<Badge
												variant={
													trigger.statusKey === "available"
														? "secondary"
														: "outline"
												}
											>
												{t(`status.${trigger.statusKey}`)}
											</Badge>
										</div>
										<CardTitle className="text-base">
											{t(`triggers.cards.${trigger.key}.title`)}
										</CardTitle>
										<CardDescription>
											{t(`triggers.cards.${trigger.key}.description`)}
										</CardDescription>
									</CardHeader>
								</Card>
							);
						})}
					</div>
				</section>

				<section className="grid gap-4">
					<div className="space-y-1">
						<h2 className="text-lg font-semibold">
							{t("actionsSection.title")}
						</h2>
						<p className="text-sm text-muted-foreground">
							{t("actionsSection.description")}
						</p>
					</div>
					<div className="grid gap-4 md:grid-cols-3">
						{actionCards.map((action) => {
							const Icon = action.icon;
							return (
								<Card className="border-border/70" key={action.key}>
									<CardHeader className="space-y-3">
										<div className="w-fit rounded-lg border border-border/70 bg-muted/40 p-2">
											<Icon className="size-4 text-foreground" />
										</div>
										<CardTitle className="text-base">
											{t(`actionsSection.cards.${action.key}.title`)}
										</CardTitle>
										<CardDescription>
											{t(`actionsSection.cards.${action.key}.description`)}
										</CardDescription>
									</CardHeader>
								</Card>
							);
						})}
					</div>
				</section>

				<Card className="border-border/70">
					<CardHeader>
						<div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
							<div className="space-y-1">
								<CardTitle className="text-lg">{t("registry.title")}</CardTitle>
								<CardDescription>{t("registry.description")}</CardDescription>
							</div>
							<Badge variant="outline">{t("registry.badge")}</Badge>
						</div>
					</CardHeader>
					<CardContent>
						{workflows.length === 0 ? (
							<div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border/70 bg-muted/20 px-6 py-10 text-center">
								<ListChecksIcon className="size-8 text-muted-foreground" />
								<div className="max-w-xl space-y-1">
									<p className="font-medium">{t("empty.title")}</p>
									<p className="text-sm text-muted-foreground">
										{t("empty.description")}
									</p>
								</div>
							</div>
						) : (
							<div className="grid gap-4 md:grid-cols-2">
								{workflows.map((workflow) => (
									<WorkflowDefinitionCard
										key={workflow.id}
										workflow={workflow}
										statusLabel={statusLabelFor(workflow.status)}
										triggerLabel={triggerLabelFor(workflow.triggerType)}
										createdLabel={t("registry.createdAt", {
											date: formatDate(workflow.createdAt),
										})}
										actionFallback={t("registry.noActions")}
									/>
								))}
							</div>
						)}
					</CardContent>
				</Card>
			</div>
		</AppShell>
	);
}
