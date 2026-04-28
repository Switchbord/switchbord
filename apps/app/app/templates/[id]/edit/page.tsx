import { createAdminClient } from "@repo/database";
import type { Metadata, Route } from "next";
import { notFound } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { TemplateBuilderShell } from "@/components/template-builder/template-builder-shell";
import {
	type BuilderTemplate,
	rowToBuilderTemplate,
} from "@/components/template-builder/template-mapper";
import { requireTemplateManagementAccess } from "@/lib/settings-auth";

export const metadata: Metadata = { title: "Edit template" };

interface PageProps {
	params: Promise<{ id: string }>;
}

const EditTemplatePage = async ({ params }: PageProps) => {
	const { id } = await params;
	const session = await requireTemplateManagementAccess();
	const admin = createAdminClient();

	const { data: row, error } = await admin
		.from("templates")
		.select("*")
		.eq("id", id)
		.eq("workspace_id", session.workspaceId)
		.maybeSingle();

	if (error || !row) notFound();

	const template: BuilderTemplate = rowToBuilderTemplate(row);

	return (
		<AppShell
			breadcrumbs={[
				{ label: "Templates", href: "/templates" as Route },
				{
					label: template.name || "Draft",
					href: `/templates/${id}` as Route,
				},
				{ label: "Edit" },
			]}
			description="Edit your WhatsApp template draft."
			noPadding
			title="Edit template"
		>
			<TemplateBuilderShell
				initialTemplate={template}
				mode="edit"
				workspaceId={session.workspaceId}
			/>
		</AppShell>
	);
};

export default EditTemplatePage;
