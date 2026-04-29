import { auth } from "@repo/auth/server";
import {
	getRuntimeStatus,
	getSettingsOverview,
	listConversations,
	listTemplates,
} from "@repo/database";
import { Button } from "@repo/design-system/components/ui/button";
import type { Metadata, Route } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { AppShell } from "@/components/app-shell";
import { InboxWorkspace } from "@/components/inbox-workspace";
import { shouldShowGettingStartedFlow } from "@/lib/onboarding-access";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

export const generateMetadata = async (): Promise<Metadata> => {
	const t = await getTranslations("inbox.page");

	return { title: t("title") };
};

const InboxPage = async ({
	searchParams,
}: {
	searchParams?: Promise<{
		conversation?: string;
		contact?: string;
		start?: string;
	}>;
}) => {
	const [authState, t] = await Promise.all([
		auth(),
		getTranslations("inbox.page"),
	]);

	if (!authState.userId) {
		redirect("/sign-in" as Route);
	}

	const access = await resolveOperatorWorkspaceAccessForRequest({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
	});

	if (access.status === "no_workspace") {
		redirect("/create-workspace" as Route);
	}

	if (access.status !== "active" || !access.workspace) {
		redirect("/pending-access?reason=pending" as Route);
	}

	const params = (await searchParams) ?? {};
	const initialConversationId =
		typeof params.conversation === "string" ? params.conversation : undefined;
	const initialContactId =
		typeof params.contact === "string" ? params.contact : undefined;
	const shouldStartContactConversation = params.start === "1";

	const [conversations, templates, runtimeStatus, settingsOverview] =
		await Promise.all([
			listConversations(50, 0, access.workspace.id),
			listTemplates(200, 0, access.workspace.id),
			getRuntimeStatus(access.workspace.id),
			// SECURITY (BORD-152): pass the resolved caller workspace id —
			// never call getSettingsOverview with no argument. The adapter
			// no longer has an env-based fallback.
			getSettingsOverview(access.workspace.id),
		]);

	if (
		shouldShowGettingStartedFlow({
			role: access.role,
			onboardingComplete: settingsOverview.onboarding.complete,
			checklist: settingsOverview.onboarding.checklist,
		})
	) {
		redirect("/settings/getting-started" as Route);
	}

	// BORD-349: derive a stable operator identity from Supabase auth so
	// typing broadcasts carry a real name rather than "Operator". The user
	// id is stable across devices/sessions, which is what the broadcast
	// channel dedupes on.
	const rawMeta = (authState.user?.user_metadata ?? {}) as Record<
		string,
		unknown
	>;
	const metaName =
		typeof rawMeta.full_name === "string"
			? rawMeta.full_name
			: typeof rawMeta.name === "string"
				? rawMeta.name
				: typeof rawMeta.display_name === "string"
					? rawMeta.display_name
					: undefined;
	const emailLocalPart =
		typeof authState.user?.email === "string"
			? authState.user.email.split("@")[0]
			: undefined;
	const currentOperator = {
		id: authState.userId,
		name: metaName ?? emailLocalPart ?? t("operatorFallback"),
	};

	return (
		<AppShell
			actions={
				<Button asChild size="sm">
					<a href="/runtime">{t("runtimeAction")}</a>
				</Button>
			}
			description={t("description")}
			runtimeStatus={runtimeStatus}
			title={t("title")}
			noPadding
		>
			<InboxWorkspace
				initialConversations={conversations}
				runtimeStatus={runtimeStatus}
				templates={templates}
				workspaceId={access.workspace.id}
				currentOperator={currentOperator}
				initialConversationId={initialConversationId}
				initialContactId={initialContactId}
				shouldStartContactConversation={shouldStartContactConversation}
			/>
		</AppShell>
	);
};

export default InboxPage;
