'use client';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface InboxStore {
  // Draft per conversation — persists across conversation switches
  drafts: Record<string, string>; // conversationId → draft text
  selectedTemplateIds: Record<string, string>; // conversationId → templateId
  
  setDraft: (conversationId: string, text: string) => void;
  clearDraft: (conversationId: string) => void;
  getDraft: (conversationId: string) => string;
  
  setSelectedTemplate: (conversationId: string, templateId: string) => void;
  clearSelectedTemplate: (conversationId: string) => void;
}

export const useInboxStore = create<InboxStore>()(
  persist(
    (set, get) => ({
      drafts: {},
      selectedTemplateIds: {},
      
      setDraft: (conversationId, text) =>
        set((state) => ({ drafts: { ...state.drafts, [conversationId]: text } })),
      
      clearDraft: (conversationId) =>
        set((state) => {
          const { [conversationId]: _, ...rest } = state.drafts;
          return { drafts: rest };
        }),
      
      getDraft: (conversationId) => get().drafts[conversationId] ?? '',
      
      setSelectedTemplate: (conversationId, templateId) =>
        set((state) => ({ selectedTemplateIds: { ...state.selectedTemplateIds, [conversationId]: templateId } })),
      
      clearSelectedTemplate: (conversationId) =>
        set((state) => {
          const { [conversationId]: _, ...rest } = state.selectedTemplateIds;
          return { selectedTemplateIds: rest };
        }),
    }),
    {
      name: 'switchbord-inbox',
      // Only persist drafts and templateIds, not the full store
      partialize: (state) => ({ drafts: state.drafts, selectedTemplateIds: state.selectedTemplateIds }),
    }
  )
);
