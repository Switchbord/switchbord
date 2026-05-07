export interface SlashShortcut {
	readonly id: string;
	readonly name: string;
	readonly body: string;
	readonly shortcut: string | null;
	readonly source: "workspace" | "personal" | "default";
}

export interface SlashShortcutContext {
	readonly contact?: {
		readonly firstName?: string | null;
		readonly name?: string | null;
		readonly email?: string | null;
		readonly phone?: string | null;
	};
	readonly agent?: {
		readonly firstName?: string | null;
		readonly name?: string | null;
	};
	readonly workspace?: {
		readonly name?: string | null;
	};
}

export const DEFAULT_TRAVEL_SLASH_SHORTCUTS: readonly SlashShortcut[] = [
	{
		id: "default-pax",
		name: "pax",
		shortcut: "/pax",
		source: "default",
		body: "Mi potete gentilmente confermare la composizione familiare per quest'anno?",
	},
	{
		id: "default-email",
		name: "email",
		shortcut: "/email",
		source: "default",
		body: "Mi potete cortesemente confermare che l'email è {contact.email}?",
	},
	{
		id: "default-periodo",
		name: "periodo",
		shortcut: "/periodo",
		source: "default",
		body: "Che periodo vi interesserebbe per questa vacanza? Se avete flessibilità, indicatemi pure anche date alternative.",
	},
	{
		id: "default-date",
		name: "date",
		shortcut: "/date",
		source: "default",
		body: "Per quali date vorreste ricevere una proposta?",
	},
	{
		id: "default-destinazione",
		name: "destinazione",
		shortcut: "/destinazione",
		source: "default",
		body: "Valutate sempre {trip.destination} o avete in mente anche altre destinazioni/zone?",
	},
	{
		id: "default-budget",
		name: "budget",
		shortcut: "/budget",
		source: "default",
		body: "Su quale fascia di prezzo massimo vorreste rimanere per questa vacanza?",
	},
	{
		id: "default-telefono",
		name: "telefono",
		shortcut: "/telefono",
		source: "default",
		body: "Possiamo fissare un appuntamento telefonico per commentare insieme le proposte? Vi posso contattare al {contact.phone}?",
	},
	{
		id: "default-preventivo",
		name: "preventivo",
		shortcut: "/preventivo",
		source: "default",
		body: "Vi ho inviato il preventivo via email. Appena riuscite a guardarlo, lo commentiamo insieme e vediamo se può fare al caso vostro.",
	},
	{
		id: "default-nonquestanno",
		name: "nonquestanno",
		shortcut: "/nonquestanno",
		source: "default",
		body: "Nessun problema, grazie per averci avvisato. Se più avanti vorrete valutare qualche proposta, siamo qui.",
	},
	{
		id: "default-optout",
		name: "optout",
		shortcut: "/optout",
		source: "default",
		body: "Grazie per averci avvisato, non vi disturberemo più.",
	},
];

export const normalizeShortcutToken = (value: string | null | undefined) =>
	String(value ?? "")
		.trim()
		.replace(/^\/+/, "")
		.toLowerCase();

export const shouldOpenSlashShortcutMenu = (draft: string) =>
	draft.startsWith("/") && !draft.includes("\n") && !/^\/\s/.test(draft);

export const getSlashShortcutQuery = (draft: string) =>
	shouldOpenSlashShortcutMenu(draft) ? draft.slice(1).trim().toLowerCase() : "";

export const filterSlashShortcuts = (
	shortcuts: readonly SlashShortcut[],
	query: string,
) => {
	const normalized = normalizeShortcutToken(query);
	if (!normalized) return shortcuts;
	return shortcuts.filter((shortcut) => {
		const name = normalizeShortcutToken(shortcut.name);
		const trigger = normalizeShortcutToken(shortcut.shortcut);
		const body = shortcut.body.toLowerCase();
		return (
			name.includes(normalized) ||
			trigger.includes(normalized) ||
			body.includes(normalized)
		);
	});
};

export type SlashShortcutKeyAction =
	| { readonly type: "dismiss" }
	| { readonly type: "highlight"; readonly index: number }
	| { readonly type: "noop" }
	| { readonly type: "select"; readonly shortcut: SlashShortcut };

export const resolveSlashShortcutKeyAction = ({
	activeIndex,
	key,
	shortcuts,
}: {
	readonly activeIndex: number;
	readonly key: string;
	readonly shortcuts: readonly SlashShortcut[];
}): SlashShortcutKeyAction | null => {
	if (key === "Escape") return { type: "dismiss" };
	if (key === "ArrowDown") {
		if (shortcuts.length === 0) return { type: "noop" };
		return { type: "highlight", index: (activeIndex + 1) % shortcuts.length };
	}
	if (key === "ArrowUp") {
		if (shortcuts.length === 0) return { type: "noop" };
		return {
			type: "highlight",
			index: (activeIndex - 1 + shortcuts.length) % shortcuts.length,
		};
	}
	if (key === "Enter" || key === "Tab") {
		const shortcut = shortcuts[activeIndex] ?? shortcuts[0];
		return shortcut ? { type: "select", shortcut } : { type: "noop" };
	}
	return null;
};

const firstToken = (value: string | null | undefined) =>
	String(value ?? "")
		.trim()
		.split(/\s+/)[0] ?? "";

export const renderSlashShortcutBody = (
	body: string,
	context: SlashShortcutContext = {},
) => {
	const replacements: Record<string, string | null | undefined> = {
		"contact.first_name":
			context.contact?.firstName ?? firstToken(context.contact?.name),
		"contact.name": context.contact?.name,
		"contact.email": context.contact?.email,
		"contact.phone": context.contact?.phone,
		"agent.first_name":
			context.agent?.firstName ?? firstToken(context.agent?.name),
		"agent.name": context.agent?.name,
		"workspace.name": context.workspace?.name,
	};
	return body.replace(/\{([a-zA-Z0-9_.]+)\}/g, (match, key: string) => {
		const value = replacements[key];
		return typeof value === "string" && value.trim().length > 0 ? value : match;
	});
};

export const mergeDefaultSlashShortcuts = (
	workspaceShortcuts: readonly SlashShortcut[],
) => {
	const existing = new Set(
		workspaceShortcuts.map((shortcut) =>
			normalizeShortcutToken(shortcut.shortcut ?? shortcut.name),
		),
	);
	return [
		...workspaceShortcuts,
		...DEFAULT_TRAVEL_SLASH_SHORTCUTS.filter(
			(shortcut) =>
				!existing.has(
					normalizeShortcutToken(shortcut.shortcut ?? shortcut.name),
				),
		),
	];
};
