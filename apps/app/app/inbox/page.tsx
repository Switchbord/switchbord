import {
	getConversationById,
	getRuntimeIdentity,
	listConversations,
	listTemplateMenu,
} from "@repo/database";
import { WILDIX_CLICK_TO_CALL_INTEGRATION_ID } from "@repo/domain";
import type { Metadata, Route } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { AppShell } from "@/components/app-shell";
import { InboxWorkspace } from "@/components/inbox-workspace";
import { withConversationContactDisplayMedia } from "@/lib/contact-display";
import { resolveGbAgentInboxAccess } from "@/lib/gb-agent-inbox-access";
import {
	isGbTravioClientContextEnabled,
	stripClientContextUnlessEnabled,
} from "@/lib/gb-travio-client-context";
import { isInboxFlowResponseBubbleEnabled } from "@/lib/inbox-flow-response-flags";
import { INITIAL_INBOX_PAGE_SIZE } from "@/lib/inbox-page-size";
import { shouldShowGettingStartedFlow } from "@/lib/onboarding-access";
import {
	getRequestAuth,
	getRequestOperatorAccess,
	getRequestSettingsOverview,
	getRequestUserSettingsProfile,
	preloadAppShellData,
	runInboxPageLoader,
} from "@/lib/request-scope";

export const generateMetadata = async (): Promise<Metadata> => {
	const t = await getTranslations("inbox.page");

	return { title: t("title") };
};

const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const parseConversationParam = (value: unknown) => {
	if (typeof value !== "string") {
		return undefined;
	}
	const normalized = value.trim();
	return UUID_PATTERN.test(normalized) ? normalized : undefined;
};

const CampaignReplyUnavailable = () => (
	<main className="space-y-3 p-6 text-sm">
		<p role="alert">
			Campaign conversation unavailable. Check your workspace or refresh.
		</p>
		<a className="underline" href="/inbox">
			Open Inbox
		</a>
	</main>
);

const InboxPage = async ({
	searchParams,
}: {
	searchParams?: Promise<{
		conversation?: string;
		campaignReply?: string;
		contact?: string;
		start?: string;
	}>;
}) =>
	// BORD-1097 / BORD-1088: one request scope for the loader (Supabase call
	// counter + memo shared with AppShell) and one timing log line.
	runInboxPageLoader("/inbox", async () => {
		const [authState, t] = await Promise.all([
			getRequestAuth(),
			getTranslations("inbox.page"),
		]);

		if (!authState.userId) {
			redirect("/sign-in" as Route);
		}
		const userId = authState.userId;
		const params = (await searchParams) ?? {};
		const campaignReply = params.campaignReply !== undefined;

		const access = await getRequestOperatorAccess({
			userId: authState.userId,
			email: authState.user?.email,
			emailConfirmed: Boolean(authState.user?.email_confirmed_at),
			...(campaignReply ? { existingMembershipOnly: true } : {}),
		});

		if (access.status === "no_workspace") {
			redirect("/create-workspace" as Route);
		}

		if (access.status !== "active" || !access.workspace) {
			redirect("/pending-access?reason=pending" as Route);
		}

		const initialConversationId = parseConversationParam(params.conversation);
		if (
			campaignReply &&
			(params.campaignReply !== "1" ||
				!initialConversationId ||
				params.conversation !== initialConversationId ||
				params.contact !== undefined ||
				params.start !== undefined)
		) {
			return <CampaignReplyUnavailable />;
		}
		const initialContactId =
			typeof params.contact === "string" ? params.contact : undefined;
		const shouldStartContactConversation = params.start === "1";
		const workspaceId = access.workspace.id;

		// BORD-1097 (API-09): AppShell's own lookups (profile, memberships) start
		// now and overlap the loads below; AppShell awaits the same promises.
		const profileInput = {
			workspaceId,
			userId,
			email: authState.user?.email ?? null,
		};
		preloadAppShellData(profileInput);
		// SECURITY (BORD-152): pass the resolved caller workspace id —
		// never call getSettingsOverview with no argument. The adapter
		// no longer has an env-based fallback.
		const settingsOverviewPromise = getRequestSettingsOverview(workspaceId);

		const [
			conversationPage,
			deepLinkedConversation,
			templates,
			settingsOverview,
			gbAgentAccess,
			initialPreferences,
		] = await Promise.all([
			// SSR ships 200 conversations so operators see a deep unread backlog
			// without paging. Preview hydration is capped at 1 message per row
			// (BORD-521), which keeps the payload tractable at this size; the
			// client's keyset "load more" pages in anything older on demand.
			// MUST stay in sync with the client's exactly-full-page comparison —
			// both sides read INITIAL_INBOX_PAGE_SIZE from lib/inbox-page-size.ts,
			// otherwise an exactly-full SSR page disables the load-more sentinel
			// and hides older conversations until a hard refresh.
			// v0.18.205: with INBOX_SORT_KEY=inbox_sort_at the first page follows
			// the keyset list's two-tier order; otherwise unchanged.
			listConversations(INITIAL_INBOX_PAGE_SIZE, 0, access.workspace.id, {
				inboxSortOrder: true,
			}),
			initialConversationId
				? getConversationById(initialConversationId, access.workspace.id).catch(
						(error: unknown) => {
							if (campaignReply) return null;
							throw error;
						},
					)
				: Promise.resolve(null),
			// Templates stay SSR'd (the composer template menu needs them at first
			// render) but as a SLIM menu — BORD-PERF (BORD-995) drops the heavy
			// `components` jsonb from the payload (~158 KB across 100 templates). The
			// dialog fetches components for the selected template on open via
			// /api/inbox/templates/[id]/components. 100 is plenty for the menu.
			listTemplateMenu(100, 0, access.workspace.id),
			settingsOverviewPromise,
			// BORD-PERF (a2): resolve the GB-Agent UI gate on the server from data
			// we already have (settingsOverview + operator identity), so the client
			// does not re-fetch /api/inbox/gb-agent/access on every mount and the
			// Pause Robot control paints on first commit. BORD-1097: chained off
			// the settings load, so it no longer waits for the conversation list.
			settingsOverviewPromise.then((overview) =>
				resolveGbAgentInboxAccess({
					workspaceId,
					userId,
					settingsOverview: overview,
				}),
			),
			// Frontend audit #8: the same memoised profile read AppShell awaits
			// (started by preloadAppShellData above), so the client no longer
			// fetches /api/user/settings on mount. On failure the client falls
			// back to that fetch, as before.
			getRequestUserSettingsProfile(profileInput).then(
				(profile) => profile.preferences,
				() => undefined,
			),
		]);
		// A campaign reply is an exact, workspace-scoped handoff, never a hint
		// to open the first row of the operator's inbox.
		if (campaignReply && deepLinkedConversation?.id !== initialConversationId) {
			return <CampaignReplyUnavailable />;
		}
		// BORD-1097 (API-08): AppShell renders only build + environment, so skip
		// getRuntimeStatus' three count=exact queries on every /inbox load.
		const runtimeStatus = getRuntimeIdentity();
		const gbTravioClientContextEnabled = isGbTravioClientContextEnabled(
			access.workspace.id,
		);
		// BORD-1128: contact avatars as authorized /api/media paths.
		const conversations = (
			deepLinkedConversation
				? [
						stripClientContextUnlessEnabled(
							deepLinkedConversation,
							access.workspace.id,
						),
						...conversationPage.filter(
							(conversation) => conversation.id !== deepLinkedConversation.id,
						),
					]
				: conversationPage
		).map((conversation) => withConversationContactDisplayMedia(conversation));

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
		const flowResponseBubbleEnabled = isInboxFlowResponseBubbleEnabled();
		const wildixClickToCallEnabled = Boolean(
			settingsOverview.developer?.integrations?.find(
				(integration) => integration.id === WILDIX_CLICK_TO_CALL_INTEGRATION_ID,
			)?.enabled,
		);

		return (
			<AppShell
				description={t("description")}
				runtimeStatus={runtimeStatus}
				title={t("title")}
				noPadding
			>
				<InboxWorkspace
					key={campaignReply ? initialConversationId : undefined}
					campaignReply={campaignReply}
					initialConversations={conversations}
					templates={templates}
					workspaceId={access.workspace.id}
					channels={settingsOverview.channels}
					currentOperator={currentOperator}
					initialConversationId={initialConversationId}
					initialContactId={initialContactId}
					shouldStartContactConversation={shouldStartContactConversation}
					flowResponseBubbleEnabled={flowResponseBubbleEnabled}
					gbTravioClientContextEnabled={gbTravioClientContextEnabled}
					wildixClickToCallEnabled={wildixClickToCallEnabled}
					initialGbAgentAccess={gbAgentAccess}
					initialPreferences={initialPreferences}
				/>
			</AppShell>
		);
	});

export default InboxPage;
