import { listTemplates } from "@repo/database";
import { AppShell } from "@/components/app-shell";
import { TemplatesWorkspace } from "@/components/templates-workspace";

const TemplatesPage = async () => {
	const templates = await listTemplates();

	return (
		<AppShell
			description="Provider-approved templates mirrored locally for safe sends and validation."
			title="Templates"
		>
			<TemplatesWorkspace initialTemplates={templates} />
		</AppShell>
	);
};

export default TemplatesPage;
