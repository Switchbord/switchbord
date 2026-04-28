import { listTemplates } from "@repo/database";
import type { Metadata } from "next";
import { AppShell } from "@/components/app-shell";
import { TemplateOrganizationWorkspace } from "@/components/templates/template-organization-workspace";
import { requireTemplateManagementAccess } from "@/lib/settings-auth";

export const metadata: Metadata = { title: "Template organization" };

const TemplateOrganizationPage = async () => {
	const { workspaceId } = await requireTemplateManagementAccess();
	const templates = await listTemplates(200, 0, workspaceId);

	return (
		<AppShell
			description="Choose the templates operators see in the inbox and give each one an operator-friendly name."
			title="Template organization"
		>
			<TemplateOrganizationWorkspace initialTemplates={templates} />
		</AppShell>
	);
};

export default TemplateOrganizationPage;
