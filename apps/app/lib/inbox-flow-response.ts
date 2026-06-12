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

const FLOW_QUESTION_LABELS: Record<string, string> = {
	adult_count: "Quanti adulti?",
	adults: "Quanti adulti?",
	arrival_date: "Data di arrivo",
	budget: "Budget indicativo",
	budget_total: "Budget indicativo",
	callback: "Vuole essere richiamato?",
	date: "Quando vorrebbe partire?",
	dates: "Quando vorrebbe partire?",
	child_ages: "Età dei bambini",
	children: "Bambini",
	children_ages: "Età dei bambini",
	departure_date: "Data di partenza",
	destination: "Dove vorrebbe andare?",
	destinations: "Dove vorrebbe andare?",
	dietary_needs: "Esigenze alimentari",
	email: "Email",
	meal_plan: "Che trattamento preferisce?",
	notes: "Note del cliente",
	party: "In quanti siete? Età bambini/ragazzi?",
	people: "In quanti siete? Età bambini/ragazzi?",
	period: "Quando vorrebbe partire?",
	phone: "Telefono",
	preferences: "Preferenze importanti",
	room_type: "Tipo di camera",
};

const HIDDEN_KEYS = new Set([
	"flow_token",
	"flowToken",
	"screen",
	"screen_id",
	"screenId",
]);

const normalizeKey = (key: string) => key.replace(/[_-]+/g, "").toLowerCase();

const humanizeKey = (key: string) => {
	const mapped = FIELD_LABELS[key];
	if (mapped) return mapped;
	return key
		.replace(/[_-]+/g, " ")
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.trim()
		.replace(/^./, (char) => char.toUpperCase());
};

const questionForKey = (key: string) => {
	const mapped =
		FLOW_QUESTION_LABELS[key] ?? FLOW_QUESTION_LABELS[normalizeKey(key)];
	if (mapped) return mapped;
	return humanizeKey(key);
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
				return text ? `${questionForKey(key)}: ${text}` : null;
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
		return text ? [{ key, label: questionForKey(key), value: text }] : [];
	});
};

export const shouldRenderFlowResponseBubble = (message: Message) =>
	getFlowResponseEntries(message).length > 0;
