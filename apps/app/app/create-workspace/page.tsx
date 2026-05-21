import { auth } from "@repo/auth/server";
import type { Route } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import {
	CreateWorkspaceForm,
	type CreateWorkspaceFormLabels,
} from "@/components/create-workspace-form";

const CreateWorkspacePage = async () => {
	const authState = await auth();

	if (!authState.userId) {
		redirect("/sign-in" as Route);
	}

	const t = await getTranslations("createWorkspace");
	const labels: CreateWorkspaceFormLabels = {
		cardTitle: t("form.cardTitle"),
		cardDescription: t("form.cardDescription"),
		nameLabel: t("form.nameLabel"),
		namePlaceholder: t("form.namePlaceholder"),
		slugLabel: t("form.slugLabel"),
		timezoneLabel: t("form.timezoneLabel"),
		nameValidationError: t("form.nameValidationError"),
		fallbackError: t("form.fallbackError"),
		networkError: t("form.networkError"),
		creating: t("form.creating"),
		submit: t("form.submit"),
	};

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
							{t("brand")}
						</span>
					</div>
					<h1 className="text-2xl font-semibold tracking-tight">
						{t("title")}
					</h1>
					<p className="mt-1 text-sm text-muted-foreground">
						{t("description")}
					</p>
				</div>
				<CreateWorkspaceForm redirectTo="/settings/billing" labels={labels} />
			</div>
		</div>
	);
};

export default CreateWorkspacePage;
