"use client";
import { create } from "zustand";
import { persist } from "zustand/middleware";

/**
 * Persisted layout state for the Template Studio resizable panels.
 * Stores panel sizes as percentages so they work across screen sizes.
 */
interface TemplateStudioStore {
	/** Layout percentages for the 3-pane builder: [structure, editor, preview] */
	builderLayout: number[];

	setBuilderLayout: (layout: number[]) => void;
}

/** Default layout: structure 28%, editor 44%, preview 28% */
export const DEFAULT_BUILDER_LAYOUT = [28, 44, 28];

export const useTemplateStudioStore = create<TemplateStudioStore>()(
	persist(
		(set) => ({
			builderLayout: DEFAULT_BUILDER_LAYOUT,

			setBuilderLayout: (layout: number[]) => set({ builderLayout: layout }),
		}),
		{
			name: "switchbord-template-studio",
			partialize: (state) => ({
				builderLayout: state.builderLayout,
			}),
		},
	),
);
