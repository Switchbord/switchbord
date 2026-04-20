import { auth } from "@repo/auth/server";
import type { Route } from "next";
import { redirect } from "next/navigation";
import { CreateWorkspaceForm } from "@/components/create-workspace-form";

const CreateWorkspacePage = async () => {
	const authState = await auth();

	if (!authState.userId) {
		redirect("/sign-in" as Route);
	}

	return (
		<div className="flex min-h-screen items-center justify-center bg-background px-6 py-10 text-foreground">
			<div className="mx-auto flex w-full max-w-lg flex-col gap-6">
				<div>
					<div className="flex items-center gap-2 mb-3">
						<div className="flex size-8 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400">
							{/* biome-ignore lint/a11y/noSvgWithoutTitle: decorative icon */}
							<svg
								className="size-5"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth={2}
								strokeLinecap="round"
								strokeLinejoin="round"
							>
								<path d="M12 2L2 7l10 5 10-5-10-5z" />
								<path d="M2 17l10 5 10-5" />
								<path d="M2 12l10 5 10-5" />
							</svg>
						</div>
						<span className="text-xs font-semibold uppercase tracking-[0.2em] text-emerald-700 dark:text-emerald-400">
							Switchbord
						</span>
					</div>
					<h1 className="text-2xl font-semibold tracking-tight">
						Create a new workspace
					</h1>
					<p className="mt-1 text-sm text-muted-foreground">
						Set up a new workspace to manage WhatsApp conversations.
					</p>
				</div>
				<CreateWorkspaceForm redirectTo="/inbox" />
			</div>
		</div>
	);
};

export default CreateWorkspacePage;
