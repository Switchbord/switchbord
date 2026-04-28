import { listTemplates } from "@repo/database";
import type { Metadata } from "next";
import { AppShell } from "@/components/app-shell";
import { TemplatesWorkspace } from "@/components/templates-workspace";
import { requireTemplateManagementAccess } from "@/lib/settings-auth";

export const metadata: Metadata = { title: "Templates" };

const TemplatesPage = async () => {
	const session = await requireTemplateManagementAccess();
	const templates = await listTemplates(200, 0, session.workspaceId);
	const canSeedStarterPack =
		session.role === "owner" || session.role === "admin";

	const stats = {
		total: templates.length,
		approved: templates.filter((t) => t.status === "approved").length,
		pending: templates.filter((t) => t.status === "pending").length,
		marketing: templates.filter((t) => t.category === "marketing").length,
		utilityAndAuth: templates.filter(
			(t) => t.category === "utility" || t.category === "authentication",
		).length,
	};

	return (
		<AppShell
			description="Provider-approved templates mirrored locally for safe sends and validation."
			title="Templates"
		>
			<TemplatesWorkspace
				canSeedStarterPack={canSeedStarterPack}
				initialTemplates={templates}
				stats={stats}
			/>
		</AppShell>
	);
};

export default TemplatesPage;
