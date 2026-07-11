"use client";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { INBOX_STORE_STORAGE_KEY } from "@/lib/inbox-local-state";

export interface InboxFilters {
	readonly assignedToMe: boolean;
	readonly assigneeIds: readonly string[];
	readonly campaignIds: readonly string[];
	readonly labelIds: readonly string[];
	readonly groupsOnly: boolean;
	readonly showArchived: boolean;
}

export interface PendingInboxAssignment {
	readonly assigneeIds: readonly string[];
	readonly assigneeNames: readonly string[];
	readonly status: "pending" | "error";
	readonly queuedAt: number;
	readonly error?: string;
}

interface InboxStore {
	// Draft per conversation — persists across conversation switches/reloads.
	drafts: Record<string, string>; // conversationId → draft text
	// Provenance for an untouched responder-generated draft. Keeping this beside
	// the persisted draft lets a later customer follow-up retire stale AI text
	// even after the operator reloads or switches away and back.
	draftSeeds: Record<
		string,
		{ readonly body: string; readonly inboundMessageId: string | null }
	>;
	selectedTemplateIds: Record<string, string>; // conversationId → templateId
	filters: InboxFilters;
	softDeletedMessageIds: Record<string, string>; // messageId → deletedAt
	pendingAssignments: Record<string, PendingInboxAssignment>;

	setDraft: (conversationId: string, text: string) => void;
	clearDraft: (conversationId: string) => void;
	getDraft: (conversationId: string) => string;
	setDraftSeed: (
		conversationId: string,
		seed: { readonly body: string; readonly inboundMessageId: string | null },
	) => void;
	clearDraftSeed: (conversationId: string) => void;
	getDraftSeed: (conversationId: string) => {
		readonly body: string;
		readonly inboundMessageId: string | null;
	} | null;

	setSelectedTemplate: (conversationId: string, templateId: string) => void;
	clearSelectedTemplate: (conversationId: string) => void;
	setFilters: (filters: Partial<InboxFilters>) => void;
	toggleCampaignFilter: (campaignId: string) => void;
	softDeleteMessage: (messageId: string, deletedAt?: string) => void;
	restoreSoftDeletedMessage: (messageId: string) => void;
	setPendingAssignment: (
		conversationId: string,
		assignment: Omit<PendingInboxAssignment, "queuedAt">,
	) => void;
	clearPendingAssignment: (conversationId: string) => void;
}

export const useInboxStore = create<InboxStore>()(
	persist(
		(set, get) => ({
			drafts: {},
			draftSeeds: {},
			selectedTemplateIds: {},
			filters: {
				assignedToMe: false,
				assigneeIds: [],
				campaignIds: [],
				labelIds: [],
				groupsOnly: false,
				showArchived: false,
			},
			softDeletedMessageIds: {},
			pendingAssignments: {},

			setDraft: (conversationId, text) =>
				set((state) => ({
					drafts: { ...state.drafts, [conversationId]: text },
				})),

			clearDraft: (conversationId) =>
				set((state) => {
					const { [conversationId]: _draft, ...drafts } = state.drafts;
					const { [conversationId]: _seed, ...draftSeeds } = state.draftSeeds;
					return { drafts, draftSeeds };
				}),

			getDraft: (conversationId) => get().drafts[conversationId] ?? "",
			setDraftSeed: (conversationId, seed) =>
				set((state) => ({
					draftSeeds: { ...state.draftSeeds, [conversationId]: seed },
				})),
			clearDraftSeed: (conversationId) =>
				set((state) => {
					const { [conversationId]: _, ...draftSeeds } = state.draftSeeds;
					return { draftSeeds };
				}),
			getDraftSeed: (conversationId) =>
				get().draftSeeds[conversationId] ?? null,

			setSelectedTemplate: (conversationId, templateId) =>
				set((state) => ({
					selectedTemplateIds: {
						...state.selectedTemplateIds,
						[conversationId]: templateId,
					},
				})),

			clearSelectedTemplate: (conversationId) =>
				set((state) => {
					const { [conversationId]: _, ...rest } = state.selectedTemplateIds;
					return { selectedTemplateIds: rest };
				}),
			setFilters: (filters) =>
				set((state) => ({ filters: { ...state.filters, ...filters } })),
			toggleCampaignFilter: (campaignId) =>
				set((state) => {
					const existing = new Set(state.filters.campaignIds);
					if (existing.has(campaignId)) {
						existing.delete(campaignId);
					} else {
						existing.add(campaignId);
					}
					return {
						filters: {
							...state.filters,
							campaignIds: [...existing],
						},
					};
				}),
			softDeleteMessage: (messageId, deletedAt) =>
				set((state) => ({
					softDeletedMessageIds: {
						...state.softDeletedMessageIds,
						[messageId]: deletedAt ?? new Date().toISOString(),
					},
				})),
			restoreSoftDeletedMessage: (messageId) =>
				set((state) => {
					const { [messageId]: _, ...rest } = state.softDeletedMessageIds;
					return { softDeletedMessageIds: rest };
				}),
			setPendingAssignment: (conversationId, assignment) =>
				set((state) => ({
					pendingAssignments: {
						...state.pendingAssignments,
						[conversationId]: {
							...assignment,
							queuedAt: Date.now(),
						},
					},
				})),
			clearPendingAssignment: (conversationId) =>
				set((state) => {
					const { [conversationId]: _, ...rest } = state.pendingAssignments;
					return { pendingAssignments: rest };
				}),
		}),
		{
			name: INBOX_STORE_STORAGE_KEY,
			// Only persist drafts and templateIds, not the full store
			partialize: (state) => ({
				drafts: state.drafts,
				draftSeeds: state.draftSeeds,
				selectedTemplateIds: state.selectedTemplateIds,
				filters: state.filters,
				softDeletedMessageIds: state.softDeletedMessageIds,
			}),
		},
	),
);
