import { listTemplates } from "@repo/database";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { AppShell } from "@/components/app-shell";

const TemplatesPage = async () => {
	const templates = await listTemplates();

	return (
		<AppShell
			description="Provider-approved templates mirrored locally for safe sends and validation."
			title="Templates"
		>
			<Card>
				<CardHeader>
					<CardTitle>Template Registry</CardTitle>
				</CardHeader>
				<CardContent className="space-y-4">
					{templates.map((template) => (
						<div className="rounded-xl border p-4" key={template.id}>
							<div className="flex items-center justify-between gap-4">
								<div>
									<div className="font-medium">{template.name}</div>
									<div className="text-sm text-muted-foreground">
										{template.category} · {template.locale}
									</div>
								</div>
								<div className="text-sm text-muted-foreground">
									{template.status}
								</div>
							</div>
							<div className="mt-3 text-sm text-muted-foreground">
								Variables: {template.variables.join(", ")}
							</div>
							<div className="mt-2 rounded-lg bg-muted px-3 py-2 text-sm">
								{template.preview}
							</div>
						</div>
					))}
				</CardContent>
			</Card>
		</AppShell>
	);
};

export default TemplatesPage;
