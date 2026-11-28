import { TemplateStudio } from "@/components/template-studio";
import { requireTemplateManagementAccess } from "@/lib/settings-auth";

export default async function TemplateStudioPage() {
	// Full-screen studio without AppShell: nothing to preload for it.
	await requireTemplateManagementAccess({ preloadAppShell: false });

	return (
		<div className="flex h-[calc(100vh-4rem)] flex-col">
			<div className="flex items-center justify-between border-b px-6 py-3">
				<h1 className="text-lg font-semibold">Template Studio</h1>
				<p className="text-sm text-muted-foreground">
					Build and preview WhatsApp templates
				</p>
			</div>
			<div className="flex-1 overflow-hidden">
				<TemplateStudio />
			</div>
		</div>
	);
}
