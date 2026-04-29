import { z } from "zod";

export const whatsappFlowStatusSchema = z.enum([
	"draft",
	"published",
	"deprecated",
	"blocked",
	"throttled",
	"failed",
]);

export const whatsappFlowJsonVersionSchema = z.enum([
	"3.0",
	"4.0",
	"5.0",
	"5.1",
	"6.0",
	"6.1",
	"6.2",
	"6.3",
	"7.0",
	"7.1",
	"7.2",
	"7.3",
]);

export const whatsappFlowActionSchema = z.discriminatedUnion("name", [
	z.object({
		name: z.literal("navigate"),
		next: z.object({ type: z.literal("screen"), name: z.string().min(1) }),
		payload: z.record(z.string(), z.unknown()).default({}),
	}),
	z.object({
		name: z.literal("complete"),
		payload: z.record(z.string(), z.unknown()).default({}),
	}),
	z.object({
		name: z.literal("data_exchange"),
		payload: z.record(z.string(), z.unknown()).default({}),
	}),
	z.object({
		name: z.literal("open_url"),
		url: z.string().url(),
	}),
]);

export const whatsappFlowComponentSchema = z
	.object({
		type: z.string().min(1),
	})
	.passthrough();

export const whatsappFlowScreenSchema = z.object({
	id: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
	title: z.string().optional(),
	terminal: z.boolean().optional(),
	success: z.boolean().optional(),
	data: z.record(z.string(), z.unknown()).optional(),
	layout: z.object({
		type: z.literal("SingleColumnLayout"),
		children: z.array(whatsappFlowComponentSchema),
	}),
});

export const whatsappFlowJsonSchema = z.object({
	version: whatsappFlowJsonVersionSchema.default("7.3"),
	data_api_version: z.enum(["3.0", "4.0"]).optional(),
	routing_model: z.record(z.string(), z.array(z.string())).optional(),
	screens: z.array(whatsappFlowScreenSchema).min(1),
});

export type WhatsappFlowJson = z.infer<typeof whatsappFlowJsonSchema>;

export type WhatsappFlowValidationIssue = {
	readonly path: string;
	readonly severity: "error" | "warning";
	readonly code: string;
	readonly message: string;
};

const MAX_FLOW_JSON_BYTES = 10 * 1024 * 1024;
const RESERVED_SCREEN_IDS = new Set(["SUCCESS"]);
const COMPONENT_MIN_VERSION: Record<string, string> = {
	CalendarPicker: "6.1",
	CheckboxGroup: "4.0",
	ChipsSelector: "6.3",
	DocumentPicker: "4.0",
	Dropdown: "4.0",
	EmbeddedLink: "6.0",
	Footer: "3.0",
	Form: "3.0",
	If: "4.0",
	Image: "3.0",
	ImageCarousel: "7.1",
	NavigationList: "6.2",
	OptIn: "3.0",
	PhotoPicker: "4.0",
	RadioButtonsGroup: "4.0",
	RichText: "5.1",
	Switch: "4.0",
	TextArea: "3.0",
	TextBody: "3.0",
	TextCaption: "3.0",
	TextHeading: "3.0",
	TextInput: "3.0",
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;

const addIssue = (
	issues: WhatsappFlowValidationIssue[],
	issue: Omit<WhatsappFlowValidationIssue, "severity"> & {
		readonly severity?: "error" | "warning";
	},
) => {
	issues.push({ severity: "error", ...issue });
};

const versionAtLeast = (version: string, major: number, minor = 0) => {
	const [rawMajor, rawMinor] = version.split(".").map(Number);
	return rawMajor > major || (rawMajor === major && (rawMinor ?? 0) >= minor);
};

const asComponentAction = (component: Record<string, unknown>) =>
	asRecord(component["on-click-action"]);

const walkForNulls = (
	value: unknown,
	path: string,
	issues: WhatsappFlowValidationIssue[],
) => {
	if (value === null) {
		addIssue(issues, {
			path,
			code: "null_value",
			message:
				"WhatsApp Flow JSON must omit absent fields instead of using explicit null values.",
		});
		return;
	}

	if (Array.isArray(value)) {
		value.forEach((item, index) => {
			walkForNulls(item, `${path}[${index}]`, issues);
		});
		return;
	}

	const record = asRecord(value);
	if (!record) {
		return;
	}

	for (const [key, child] of Object.entries(record)) {
		walkForNulls(child, path ? `${path}.${key}` : key, issues);
	}
};

const hasCompleteFooter = (screen: WhatsappFlowJson["screens"][number]) =>
	screen.layout.children.some((component) => {
		if (component.type !== "Footer") {
			return false;
		}
		const action = asRecord(component["on-click-action"]);
		return action?.name === "complete";
	});

const hasPathToTerminal = (
	screenId: string,
	routingModel: Record<string, string[]>,
	terminalIds: ReadonlySet<string>,
): boolean => {
	const visited = new Set<string>();
	const stack = [screenId];

	while (stack.length > 0) {
		const current = stack.pop();
		if (!current || visited.has(current)) {
			continue;
		}
		visited.add(current);

		if (terminalIds.has(current)) {
			return true;
		}

		for (const next of routingModel[current] ?? []) {
			if (!visited.has(next)) {
				stack.push(next);
			}
		}
	}

	return false;
};

export const validateWhatsappFlowJson = (
	flowJson: unknown,
): WhatsappFlowValidationIssue[] => {
	const issues: WhatsappFlowValidationIssue[] = [];

	let serialized = "";
	try {
		serialized = JSON.stringify(flowJson);
	} catch {
		addIssue(issues, {
			path: "",
			code: "json_not_serializable",
			message: "WhatsApp Flow JSON must be JSON-serializable.",
		});
	}

	if (
		serialized &&
		new TextEncoder().encode(serialized).byteLength > MAX_FLOW_JSON_BYTES
	) {
		addIssue(issues, {
			path: "",
			code: "flow_json_too_large",
			message: "WhatsApp Flow JSON must be 10 MB or smaller.",
		});
	}

	walkForNulls(flowJson, "", issues);

	const parsed = whatsappFlowJsonSchema.safeParse(flowJson);
	if (!parsed.success) {
		for (const issue of parsed.error.issues) {
			addIssue(issues, {
				path: issue.path.join("."),
				code: "schema_invalid",
				message: issue.message,
			});
		}
		return issues;
	}

	const flow = parsed.data;
	const screenIds = new Set<string>();
	const terminalIds = new Set<string>();

	flow.screens.forEach((screen, screenIndex) => {
		const screenPath = `screens[${screenIndex}]`;

		if (RESERVED_SCREEN_IDS.has(screen.id)) {
			addIssue(issues, {
				path: `${screenPath}.id`,
				code: "reserved_screen_id",
				message: `Screen ID "${screen.id}" is reserved by WhatsApp Flows and cannot be used.`,
			});
		}

		if (screenIds.has(screen.id)) {
			addIssue(issues, {
				path: `${screenPath}.id`,
				code: "duplicate_screen_id",
				message: `Screen ID "${screen.id}" appears more than once.`,
			});
		}
		screenIds.add(screen.id);

		if (screen.terminal === true) {
			terminalIds.add(screen.id);
		}

		let footerCount = 0;
		screen.layout.children.forEach((component, componentIndex) => {
			const componentPath = `${screenPath}.layout.children[${componentIndex}]`;
			const minVersion = COMPONENT_MIN_VERSION[component.type];
			if (!minVersion) {
				addIssue(issues, {
					path: `${componentPath}.type`,
					code: "unsupported_component_type",
					message: `Component type "${component.type}" is not supported by the Flow validator.`,
				});
			} else {
				const [minimumMajor, minimumMinor = 0] = minVersion
					.split(".")
					.map(Number);
				if (!versionAtLeast(flow.version, minimumMajor ?? 0, minimumMinor)) {
					addIssue(issues, {
						path: `${componentPath}.type`,
						code: "component_version_unsupported",
						message: `Component type "${component.type}" requires Flow JSON ${minVersion} or newer.`,
					});
				}
			}

			const action = asComponentAction(component);
			if (
				action?.name === "update_data" &&
				!versionAtLeast(flow.version, 6, 0)
			) {
				addIssue(issues, {
					path: `${componentPath}.on-click-action.name`,
					code: "action_version_unsupported",
					message: "update_data actions require Flow JSON 6.0 or newer.",
				});
			}
			if (action?.name === "open_url" && !versionAtLeast(flow.version, 6, 0)) {
				addIssue(issues, {
					path: `${componentPath}.on-click-action.name`,
					code: "action_version_unsupported",
					message: "open_url actions require Flow JSON 6.0 or newer.",
				});
			}

			if (component.type === "Footer") {
				footerCount += 1;
			}
		});

		if (footerCount > 1) {
			addIssue(issues, {
				path: `${screenPath}.layout.children`,
				code: "multiple_footers",
				message: "A Flow screen can contain at most one Footer component.",
			});
		}

		if (screen.terminal === true && !hasCompleteFooter(screen)) {
			addIssue(issues, {
				path: `${screenPath}.layout.children`,
				code: "terminal_missing_complete_footer",
				message:
					'Terminal screens must include a Footer with on-click-action.name = "complete".',
			});
		}
	});

	if (terminalIds.size === 0) {
		addIssue(issues, {
			path: "screens",
			code: "missing_terminal_screen",
			message: "At least one screen must be marked terminal.",
		});
	}

	const routingModel = flow.routing_model ?? {};
	for (const [source, targets] of Object.entries(routingModel)) {
		if (!screenIds.has(source)) {
			addIssue(issues, {
				path: `routing_model.${source}`,
				code: "invalid_routing_source",
				message: `Routing source screen "${source}" does not exist.`,
			});
		}

		targets.forEach((target, index) => {
			if (!screenIds.has(target)) {
				addIssue(issues, {
					path: `routing_model.${source}[${index}]`,
					code: "invalid_routing_target",
					message: `Routing target screen "${target}" does not exist.`,
				});
			}

			if (target === source) {
				addIssue(issues, {
					path: `routing_model.${source}[${index}]`,
					code: "self_route",
					message: `Screen "${source}" cannot route to itself.`,
				});
			}
		});
	}

	if (terminalIds.size > 0) {
		flow.screens.forEach((screen, screenIndex) => {
			if (screen.terminal === true) {
				return;
			}

			if (!hasPathToTerminal(screen.id, routingModel, terminalIds)) {
				addIssue(issues, {
					path: `screens[${screenIndex}]`,
					code: "non_terminal_without_terminal_path",
					message: `Non-terminal screen "${screen.id}" does not have a path to a terminal screen.`,
				});
			}
		});
	}

	return issues;
};
