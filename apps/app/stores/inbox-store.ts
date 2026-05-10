"use client";
import { create } from "zustand";
import { persist } from "zustand/middleware";

export interface InboxFilters {
	readonly assignedToMe: boolean;
	readonly assigneeIds: readonly string[];
	readonly campaignIds: readonly string[];
	readonly labelIds: readonly string[];
	readonly groupsOnly: boolean;
	readonly showArchived: boolean;
}

interface InboxStore {
	// Draft per conversation — persists across conversation switches
	drafts: Record<string, string>; // conversationId → draft text
	selectedTemplateIds: Record<string, string>; // conversationId → templateId
	filters: InboxFilters;

	setDraft: (conversationId: string, text: string) => void;
	clearDraft: (conversationId: string) => void;
	getDraft: (conversationId: string) => string;

	setSelectedTemplate: (conversationId: string, templateId: string) => void;
	clearSelectedTemplate: (conversationId: string) => void;
	setFilters: (filters: Partial<InboxFilters>) => void;
	toggleCampaignFilter: (campaignId: string) => void;
}

export const useInboxStore = create<InboxStore>()(
	persist(
		(set, get) => ({
			drafts: {},
			selectedTemplateIds: {},
			filters: {
				assignedToMe: false,
				assigneeIds: [],
				campaignIds: [],
				labelIds: [],
				groupsOnly: false,
				showArchived: false,
			},

			setDraft: (conversationId, text) =>
				set((state) => ({
					drafts: { ...state.drafts, [conversationId]: text },
				})),

			clearDraft: (conversationId) =>
				set((state) => {
					const { [conversationId]: _, ...rest } = state.drafts;
					return { drafts: rest };
				}),

			getDraft: (conversationId) => get().drafts[conversationId] ?? "",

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
		}),
		{
			name: "switchbord-inbox",
			// Only persist drafts and templateIds, not the full store
			partialize: (state) => ({
				drafts: state.drafts,
				selectedTemplateIds: state.selectedTemplateIds,
				filters: state.filters,
			}),
		},
	),
);
