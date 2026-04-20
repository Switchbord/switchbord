"use client";

import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useState,
} from "react";

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

type CommandPaletteContextValue = {
	isOpen: boolean;
	open: () => void;
	close: () => void;
	toggle: () => void;
};

const CommandPaletteContext = createContext<CommandPaletteContextValue | null>(
	null,
);

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export const CommandPaletteProvider = ({
	children,
}: {
	children: ReactNode;
}) => {
	const [isOpen, setIsOpen] = useState(false);

	const open = useCallback(() => setIsOpen(true), []);
	const close = useCallback(() => setIsOpen(false), []);
	const toggle = useCallback(() => setIsOpen((prev) => !prev), []);

	return (
		<CommandPaletteContext.Provider value={{ isOpen, open, close, toggle }}>
			{children}
		</CommandPaletteContext.Provider>
	);
};

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export const useCommandPalette = () => {
	const ctx = useContext(CommandPaletteContext);
	if (!ctx) {
		throw new Error(
			"useCommandPalette must be used within a CommandPaletteProvider",
		);
	}
	return ctx;
};
