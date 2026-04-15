'use client';
import { create } from 'zustand';
import type { WorkspaceSecretKind } from '@repo/domain';

interface SettingsStore {
  // Pending (unsaved) form values per settings panel
  pendingSecrets: Partial<Record<WorkspaceSecretKind, string>>;
  pendingChannelConfig: {
    phoneNumberId?: string;
    wabaId?: string;
    displayName?: string;
  };
  pendingWorkspaceProfile: {
    name?: string;
    slug?: string;
    timezone?: string;
  };
  
  // Track which panels have unsaved changes
  dirtyPanels: Set<string>;
  
  setPendingSecret: (kind: WorkspaceSecretKind, value: string) => void;
  clearPendingSecrets: () => void;
  
  setPendingChannelField: (field: keyof SettingsStore['pendingChannelConfig'], value: string) => void;
  clearPendingChannel: () => void;
  
  setPendingProfileField: (field: keyof SettingsStore['pendingWorkspaceProfile'], value: string) => void;
  clearPendingProfile: () => void;
  
  markDirty: (panel: string) => void;
  markClean: (panel: string) => void;
  isDirty: (panel: string) => boolean;
}

export const useSettingsStore = create<SettingsStore>()((set, get) => ({
  pendingSecrets: {},
  pendingChannelConfig: {},
  pendingWorkspaceProfile: {},
  dirtyPanels: new Set(),
  
  setPendingSecret: (kind, value) =>
    set((state) => ({
      pendingSecrets: { ...state.pendingSecrets, [kind]: value },
    })),
  
  clearPendingSecrets: () => set({ pendingSecrets: {} }),
  
  setPendingChannelField: (field, value) =>
    set((state) => ({
      pendingChannelConfig: { ...state.pendingChannelConfig, [field]: value },
    })),
  
  clearPendingChannel: () => set({ pendingChannelConfig: {} }),
  
  setPendingProfileField: (field, value) =>
    set((state) => ({
      pendingWorkspaceProfile: { ...state.pendingWorkspaceProfile, [field]: value },
    })),
  
  clearPendingProfile: () => set({ pendingWorkspaceProfile: {} }),
  
  markDirty: (panel) =>
    set((state) => ({
      dirtyPanels: new Set([...state.dirtyPanels, panel]),
    })),
  
  markClean: (panel) =>
    set((state) => {
      const next = new Set(state.dirtyPanels);
      next.delete(panel);
      return { dirtyPanels: next };
    }),
  
  isDirty: (panel) => get().dirtyPanels.has(panel),
}));
