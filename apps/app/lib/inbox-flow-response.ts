import type { Message } from "@repo/domain";

export type FlowResponseEntry = {
	readonly key: string;
	readonly label: string;
	readonly value: string;
};

const FIELD_LABELS: Record<string, string> = {
	party: "Gruppo",
	people: "Gruppo",
	guests: "Ospiti",
	adults: "Adulti",
	children: "Bambini",
	children_ages: "Età bambini",
	child_ages: "Età bambini",
	dates: "Date",
	date: "Date",
	period: "Periodo",
	destinations: "Destinazioni",
	destination: "Destinazione",
	preferences: "Preferenze",
	preference: "Preferenze",
	budget: "Budget",
	budget_total: "Budget",
	meal_plan: "Trattamento",
	notes: "Note",
	callback: "Richiamare",
	phone: "Telefono",
	email: "Email",
	flow_token: "Flow token",
};

const HIDDEN_KEYS = new Set([
	"flow_token",
	"flowToken",
	"screen",
	"screen_id",
	"screenId",
]);

const humanizeKey = (key: string) => {
	const mapped = FIELD_LABELS[key];
	if (mapped) return mapped;
	return key
		.replace(/[_-]+/g, " ")
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.trim()
		.replace(/^./, (char) => char.toUpperCase());
};

const stringifyFlowValue = (value: unknown): string | null => {
	if (value === null || value === undefined) return null;
	if (typeof value === "string") {
		const trimmed = value.trim();
		return trimmed.length > 0 ? trimmed : null;
	}
	if (typeof value === "number" || typeof value === "boolean") {
		return String(value);
	}
	if (Array.isArray(value)) {
		const parts = value
			.map((entry) => stringifyFlowValue(entry))
			.filter((entry): entry is string => Boolean(entry));
		return parts.length > 0 ? parts.join(", ") : null;
	}
	if (typeof value === "object") {
		const entries = Object.entries(value as Record<string, unknown>)
			.map(([key, entry]) => {
				const text = stringifyFlowValue(entry);
				return text ? `${humanizeKey(key)}: ${text}` : null;
			})
			.filter((entry): entry is string => Boolean(entry));
		return entries.length > 0 ? entries.join(" · ") : null;
	}
	return null;
};

export const getFlowResponseForMessage = (
	message: Message,
): Record<string, unknown> | null => {
	if (message.meta?.replyKind !== "interactive_flow") return null;
	return message.meta.flowResponseRedacted ?? null;
};

export const getFlowResponseEntries = (
	message: Message,
): FlowResponseEntry[] => {
	const response = getFlowResponseForMessage(message);
	if (!response) return [];
	return Object.entries(response).flatMap(([key, value]) => {
		if (HIDDEN_KEYS.has(key)) return [];
		const text = stringifyFlowValue(value);
		return text ? [{ key, label: humanizeKey(key), value: text }] : [];
	});
};

export const shouldRenderFlowResponseBubble = (message: Message) =>
	getFlowResponseEntries(message).length > 0;
