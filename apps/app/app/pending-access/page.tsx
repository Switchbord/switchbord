import { UserButton } from "@repo/auth/client";
import { auth } from "@repo/auth/server";
import { Badge } from "@repo/design-system/components/ui/badge";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from "@repo/design-system/components/ui/empty";
import type { Route } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

const PendingAccessPage = async () => {
	const authState = await auth();

	if (!authState.userId) {
		redirect("/sign-in" as Route);
	}

	const access = await resolveOperatorWorkspaceAccessForRequest({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
	});

	if (access.status === "active") {
		redirect("/" as Route);
	}

	if (access.status === "no_workspace") {
		redirect("/create-workspace" as Route);
	}

	const t = await getTranslations();
	const userButtonLabels = {
		operatorFallback: t("auth.userButton.operatorFallback"),
		signingOut: t("auth.userButton.signingOut"),
		userSettings: t("auth.userButton.userSettings"),
		language: t("auth.userButton.language"),
		changePassword: t("auth.userButton.changePassword"),
		logOut: t("auth.userButton.logOut"),
	};

	return (
		<div className="min-h-screen bg-background px-6 py-10 text-foreground">
			<div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
				<div className="flex items-center justify-between gap-3">
					<div>
						<p className="text-xs uppercase tracking-[0.32em] text-muted-foreground">
							{t("pendingAccess.brand")}
						</p>
						<h1 className="text-2xl font-semibold tracking-tight">
							{t("pendingAccess.title")}
						</h1>
					</div>
					<UserButton labels={userButtonLabels} />
				</div>

				<Card className="border-border/70">
					<CardHeader>
						<CardDescription>
							{t("pendingAccess.accessControl")}
						</CardDescription>
						<CardTitle>{t("pendingAccess.membershipRequired")}</CardTitle>
						<CardDescription>
							{t("pendingAccess.membershipDescription", {
								email: authState.user?.email ?? t("pendingAccess.signedInUser"),
							})}
						</CardDescription>
					</CardHeader>
					<CardContent>
						<Empty className="min-h-0 items-start rounded-xl border border-border/70 px-0 py-0 shadow-none">
							<EmptyHeader className="items-start gap-3 px-6 py-6 text-left">
								<Badge variant="secondary">
									{t("pendingAccess.actionRequired")}
								</Badge>
								<EmptyTitle>{t("pendingAccess.askAdmin")}</EmptyTitle>
								<EmptyDescription>{access.nextStep}</EmptyDescription>
							</EmptyHeader>
						</Empty>
					</CardContent>
				</Card>
			</div>
		</div>
	);
};

export default PendingAccessPage;
