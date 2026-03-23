"use client";

import { ContactDrawer } from "@repo/design-system/components/ui/contact-drawer";
import { ConversationDetail } from "@repo/design-system/components/ui/conversation-detail";
import { ConversationList } from "@repo/design-system/components/ui/conversation-list";
import { useFeatureFlags } from "@repo/design-system/components/ui/feature-flags";
import { TemplateSendPanel } from "@repo/design-system/components/ui/template-send-panel";
import { WhatsAppDashboard } from "@repo/design-system/components/ui/whatsapp-dashboard";
import { startTransition, useState } from "react";
import { conversations, templates } from "@/app/data/whatsapp";

export const InboxDashboard = () => {
	const [selectedConversationId, setSelectedConversationId] = useState(
		conversations[0]?.id ?? null,
	);
	const [selectedTemplateId, setSelectedTemplateId] = useState(
		templates[0]?.id ?? null,
	);
	const [searchValue, setSearchValue] = useState("");
	const flags = useFeatureFlags();

	const activeConversation =
		conversations.find(
			(conversation) => conversation.id === selectedConversationId,
		) ?? null;

	return (
		<WhatsAppDashboard
			header={
				<div className="flex flex-wrap items-center justify-between gap-4">
					<div>
						<p className="text-xs uppercase tracking-[0.3em] text-slate-400">
							Live Operations
						</p>
						<h2 className="text-xl font-semibold text-white">
							Inbox, templates, and contact context in one surface
						</h2>
					</div>
					<div className="flex gap-2 text-xs uppercase tracking-[0.25em] text-slate-300">
						<span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 py-1">
							Webhooks first
						</span>
						<span className="rounded-full border border-white/10 bg-white/5 px-3 py-1">
							Forward-only migration
						</span>
					</div>
				</div>
			}
			sidebar={
				<ConversationList
					conversations={conversations}
					onSearch={setSearchValue}
					onSelect={(conversationId) => {
						startTransition(() => {
							setSelectedConversationId(conversationId);
						});
					}}
					searchValue={searchValue}
					selectedId={selectedConversationId}
				/>
			}
			main={
				<ConversationDetail
					conversation={activeConversation}
					onOpenContact={() => undefined}
					onSendTemplate={() => undefined}
				/>
			}
			contactPanel={
				flags.contactDrawer ? (
					<ContactDrawer conversation={activeConversation} />
				) : undefined
			}
			statusBar={
				<div className="flex flex-col gap-3">
					<div className="grid gap-3 text-[0.7rem] uppercase tracking-[0.25em] text-slate-300 md:grid-cols-4">
						<div className="rounded-2xl border border-white/10 bg-white/5 px-3 py-2">
							Conversations: {conversations.length}
						</div>
						<div className="rounded-2xl border border-white/10 bg-white/5 px-3 py-2">
							Templates: {templates.length}
						</div>
						<div className="rounded-2xl border border-white/10 bg-white/5 px-3 py-2">
							Presence: {flags.realtimePresence ? "On" : "Off"}
						</div>
						<div className="rounded-2xl border border-white/10 bg-white/5 px-3 py-2">
							Drafting: {flags.inboxDrafting ? "On" : "Off"}
						</div>
					</div>
					{flags.templateComposer ? (
						<TemplateSendPanel
							onSelect={(templateId) => {
								startTransition(() => {
									setSelectedTemplateId(templateId);
								});
							}}
							selectedId={selectedTemplateId}
							templates={templates}
						/>
					) : null}
				</div>
			}
		/>
	);
};
