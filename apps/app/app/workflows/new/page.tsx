import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { ArrowLeftIcon, WorkflowIcon } from "lucide-react";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { AppShell } from "@/components/app-shell";

export const metadata: Metadata = { title: "Plan workflow" };

export default async function NewWorkflowPage() {
	const t = await getTranslations("workflows.new");

	return (
		<AppShell
			description={t("description")}
			title={t("title")}
			breadcrumbs={[
				{ label: t("breadcrumbs.workflows"), href: "/workflows" as Route },
				{ label: t("breadcrumbs.current") },
			]}
		>
			<Card className="border-border/70">
				<CardHeader className="space-y-3">
					<div className="flex items-center justify-between gap-3">
						<div className="rounded-lg border border-border/70 bg-muted/40 p-2">
							<WorkflowIcon className="size-5 text-foreground" />
						</div>
						<Badge variant="outline">{t("badge")}</Badge>
					</div>
					<CardTitle>{t("cardTitle")}</CardTitle>
					<CardDescription>{t("cardDescription")}</CardDescription>
				</CardHeader>
				<CardContent>
					<Button asChild variant="outline">
						<Link href={"/workflows" as Route}>
							<ArrowLeftIcon data-icon="inline-start" />
							{t("back")}
						</Link>
					</Button>
				</CardContent>
			</Card>
		</AppShell>
	);
}
