"use client";

import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useMemo,
	useState,
} from "react";

interface CommandPaletteContextValue {
	isOpen: boolean;
	open: () => void;
	close: () => void;
	toggle: () => void;
	isShortcutsOpen: boolean;
	openShortcuts: () => void;
	closeShortcuts: () => void;
}

const CommandPaletteContext = createContext<CommandPaletteContextValue | null>(
	null,
);

export const useCommandPalette = (): CommandPaletteContextValue => {
	const ctx = useContext(CommandPaletteContext);
	if (!ctx) {
		throw new Error(
			"useCommandPalette must be used within a CommandPaletteProvider",
		);
	}
	return ctx;
};

export const CommandPaletteProvider = ({
	children,
}: {
	children: ReactNode;
}) => {
	const [isOpen, setIsOpen] = useState(false);
	const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);

	const open = useCallback(() => setIsOpen(true), []);
	const close = useCallback(() => setIsOpen(false), []);
	const toggle = useCallback(() => setIsOpen((prev) => !prev), []);
	const openShortcuts = useCallback(() => setIsShortcutsOpen(true), []);
	const closeShortcuts = useCallback(() => setIsShortcutsOpen(false), []);

	const value = useMemo<CommandPaletteContextValue>(
		() => ({
			isOpen,
			open,
			close,
			toggle,
			isShortcutsOpen,
			openShortcuts,
			closeShortcuts,
		}),
		[
			isOpen,
			open,
			close,
			toggle,
			isShortcutsOpen,
			openShortcuts,
			closeShortcuts,
		],
	);

	return (
		<CommandPaletteContext.Provider value={value}>
			{children}
		</CommandPaletteContext.Provider>
	);
};
