import { createAdminClient } from "@repo/database";
import type { Metadata } from "next";
import { AppShell } from "@/components/app-shell";
import { TemplateBuilderShell } from "@/components/template-builder/template-builder-shell";
import { requireTemplateManagementAccess } from "@/lib/settings-auth";

export const metadata: Metadata = { title: "New template" };

const NewTemplatePage = async () => {
	const session = await requireTemplateManagementAccess();
	// Touch admin client to surface auth errors early.
	createAdminClient();

	return (
		<AppShell
			breadcrumbs={[
				{ label: "Templates", href: "/templates" },
				{ label: "New" },
			]}
			description="Compose and submit a WhatsApp message template for review."
			noPadding
			title="New template"
		>
			<TemplateBuilderShell mode="create" workspaceId={session.workspaceId} />
		</AppShell>
	);
};

export default NewTemplatePage;
