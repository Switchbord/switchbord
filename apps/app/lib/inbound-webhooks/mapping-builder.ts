import type { Template } from "@repo/domain";

export type MappingSourceMode = "path" | "literal" | "json";

export interface MappingSource {
	readonly mode: MappingSourceMode;
	readonly value: string;
}

export type WebhookTemplateRequirementKind =
	| "body"
	| "button_url"
	| "header_document";

export interface WebhookTemplateRequirement {
	readonly key: string;
	readonly kind: WebhookTemplateRequirementKind;
	readonly label: string;
	readonly target: string;
	readonly required: boolean;
	readonly hint?: string;
	readonly buttonIndex?: number;
}

export interface WebhookMappingBuildInput {
	readonly recipient: MappingSource;
	readonly templateName?: MappingSource;
	readonly templateLocale?: MappingSource;
	readonly externalId?: MappingSource;
	readonly requirements: readonly WebhookTemplateRequirement[];
	readonly requirementSources: Readonly<Record<string, MappingSource>>;
}

export interface WebhookMappingPreviewInput {
	readonly workspaceId?: string;
	readonly channelId?: string;
	readonly templateName?: string;
	readonly templateLocale?: string;
	readonly mapping: Record<string, string>;
	readonly samplePayload: unknown;
	readonly allowedTemplateNames?: readonly string[];
	readonly requirements?: readonly WebhookTemplateRequirement[];
	readonly idempotencyKey?: string;
	readonly dryRun?: boolean;
}

export interface WebhookMappingValidationIssue {
	readonly field: string;
	readonly code: string;
	readonly message: string;
}

const UNSAFE_PATH_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);

export const isSafeMappingTarget = (target: string): boolean =>
	target
		.split(".")
		.filter(Boolean)
		.every((segment) => !UNSAFE_PATH_SEGMENTS.has(segment));

export const validateMappingTargets = (
	mapping: Record<string, string>,
): WebhookMappingValidationIssue[] =>
	Object.keys(mapping)
		.filter((target) => !isSafeMappingTarget(target))
		.map((target) => ({
			field: target,
			code: "invalid_mapping_target",
			message:
				"Mapping targets may not contain __proto__, prototype, or constructor segments.",
		}));

export interface WebhookMappingPreviewResult {
	readonly ok: boolean;
	readonly issues: readonly WebhookMappingValidationIssue[];
	readonly preview: Record<string, unknown>;
}

export const DEFAULT_WEBHOOK_SAMPLE_PAYLOAD = JSON.stringify(
	{
		customer: {
			phone: "+15551234567",
			name: "Avery Customer",
		},
		receipt: {
			id: "rcpt_1001",
			number: "R-1001",
			amount: "$42.50",
			link: "https://example.com/receipts/R-1001",
			pdf: "https://example.com/receipts/R-1001.pdf",
		},
		event: {
			locale: "en_US",
		},
	},
	null,
	2,
);

const PATH_PREFIX = "path:";
const LITERAL_PREFIX = "literal:";
const JSON_PREFIX = "json:";

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

export const compileMappingSource = (source: MappingSource): string => {
	const trimmed = source.value.trim();
	if (source.mode === "path") {
		return `${PATH_PREFIX}${trimmed}`;
	}
	if (source.mode === "json") {
		return `${JSON_PREFIX}${trimmed}`;
	}
	return `${LITERAL_PREFIX}${source.value}`;
};

export const createPathSource = (value = ""): MappingSource => ({
	mode: "path",
	value,
});

export const createLiteralSource = (value = ""): MappingSource => ({
	mode: "literal",
	value,
});

export const createJsonSource = (value = ""): MappingSource => ({
	mode: "json",
	value,
});

const extractNumericToken = (token: string): number | null => {
	const match = token.match(/\{\{\s*(\d+)\s*\}\}/);
	if (!match) return null;
	return Number.parseInt(match[1] ?? "", 10);
};

const extractVariableTokens = (text: string): string[] => {
	const seen = new Set<string>();
	const tokens: string[] = [];
	for (const match of text.matchAll(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g)) {
		const token = match[1] ?? "";
		if (token && !seen.has(token)) {
			seen.add(token);
			tokens.push(token);
		}
	}
	return tokens.sort((left, right) => {
		const leftNumber = Number.parseInt(left, 10);
		const rightNumber = Number.parseInt(right, 10);
		if (String(leftNumber) === left && String(rightNumber) === right) {
			return leftNumber - rightNumber;
		}
		return left.localeCompare(right);
	});
};

const bodyRequirementForToken = (
	token: string,
): WebhookTemplateRequirement => ({
	key: `body.${token}`,
	kind: "body",
	label: `Body variable {{${token}}}`,
	target: `parameters.body.${token}`,
	required: true,
	hint: `Value inserted into {{${token}}} in the template body.`,
});

export const extractWebhookTemplateRequirements = (
	template: Pick<Template, "components" | "variables">,
): WebhookTemplateRequirement[] => {
	const components = Array.isArray(template.components)
		? template.components
		: [];
	const requirements: WebhookTemplateRequirement[] = [];
	const seenBodyTokens = new Set<string>();

	for (const component of components) {
		const type =
			typeof component.type === "string" ? component.type.toUpperCase() : "";
		if (type === "BODY" && typeof component.text === "string") {
			for (const token of extractVariableTokens(component.text)) {
				if (seenBodyTokens.has(token)) continue;
				seenBodyTokens.add(token);
				requirements.push(bodyRequirementForToken(token));
			}
		}

		if (type === "HEADER") {
			const format =
				typeof component.format === "string"
					? component.format.toUpperCase()
					: "";
			if (format === "DOCUMENT") {
				requirements.push({
					key: "header.document.link",
					kind: "header_document",
					label: "PDF document link",
					target: "parameters.header.document.link",
					required: true,
					hint: "Must resolve to a public HTTPS URL for the PDF receipt.",
				});
				requirements.push({
					key: "header.document.filename",
					kind: "header_document",
					label: "PDF filename",
					target: "parameters.header.document.filename",
					required: false,
					hint: "Optional filename shown by WhatsApp.",
				});
			}
		}

		if (type === "BUTTONS" && Array.isArray(component.buttons)) {
			component.buttons.forEach((button: unknown, buttonIndex: number) => {
				if (!isRecord(button)) return;
				const buttonType =
					typeof button.type === "string" ? button.type.toUpperCase() : "";
				const url = typeof button.url === "string" ? button.url : "";
				if (buttonType !== "URL" || !/\{\{\s*\d+\s*\}\}/.test(url)) {
					return;
				}
				const token = url.match(/\{\{\s*\d+\s*\}\}/)?.[0] ?? "{{1}}";
				const position = extractNumericToken(token) ?? 1;
				requirements.push({
					key: `button.${buttonIndex}.url.${position}`,
					kind: "button_url",
					label: `URL button ${buttonIndex + 1} variable {{${position}}}`,
					target: `parameters.buttons.url.${buttonIndex}.text`,
					required: true,
					buttonIndex,
					hint: `Dynamic part of ${url}.`,
				});
			});
		}
	}

	if (requirements.some((requirement) => requirement.kind === "body")) {
		return requirements;
	}

	for (const rawVariable of template.variables ?? []) {
		const variable = String(rawVariable).replace(/[{}\s]/g, "");
		if (!variable || seenBodyTokens.has(variable)) continue;
		seenBodyTokens.add(variable);
		requirements.push(bodyRequirementForToken(variable));
	}

	return requirements;
};

export const buildInboundWebhookMapping = (
	input: WebhookMappingBuildInput,
): Record<string, string> => {
	const mapping: Record<string, string> = {};
	if (input.recipient.value.trim()) {
		mapping.to = compileMappingSource(input.recipient);
	}
	if (input.templateName?.value.trim()) {
		mapping.templateName = compileMappingSource(input.templateName);
	}
	if (input.templateLocale?.value.trim()) {
		mapping.templateLocale = compileMappingSource(input.templateLocale);
	}
	if (input.externalId?.value.trim()) {
		mapping.externalId = compileMappingSource(input.externalId);
	}

	for (const requirement of input.requirements) {
		const source = input.requirementSources[requirement.key];
		if (source?.value.trim()) {
			mapping[requirement.target] = compileMappingSource(source);
		}
	}

	for (const requirement of input.requirements) {
		if (
			requirement.kind === "button_url" &&
			requirement.buttonIndex !== undefined
		) {
			mapping[`parameters.buttons.url.${requirement.buttonIndex}.index`] =
				`${JSON_PREFIX}${requirement.buttonIndex}`;
		}
	}

	return mapping;
};

export const parseWebhookSamplePayload = (
	text: string,
): { ok: true; value: unknown } | { ok: false; message: string } => {
	try {
		return { ok: true, value: text.trim() ? JSON.parse(text) : {} };
	} catch {
		return { ok: false, message: "Sample payload must be valid JSON." };
	}
};

export const getValueByDotPath = (input: unknown, path: string): unknown => {
	if (!path) return undefined;
	return path.split(".").reduce<unknown>((current, segment) => {
		if (current === null || current === undefined) return undefined;
		if (Array.isArray(current) && /^\d+$/.test(segment)) {
			return current[Number(segment)];
		}
		if (typeof current === "object") {
			return (current as Record<string, unknown>)[segment];
		}
		return undefined;
	}, input);
};

export const resolveMappingExpression = (
	payload: unknown,
	expression: string,
): unknown => {
	if (expression.startsWith(PATH_PREFIX)) {
		return getValueByDotPath(
			payload,
			expression.slice(PATH_PREFIX.length).trim(),
		);
	}
	if (expression.startsWith(LITERAL_PREFIX)) {
		return expression.slice(LITERAL_PREFIX.length);
	}
	if (expression.startsWith(JSON_PREFIX)) {
		try {
			return JSON.parse(expression.slice(JSON_PREFIX.length));
		} catch {
			return undefined;
		}
	}
	return getValueByDotPath(payload, expression);
};

const shouldCreateArrayForChild = (segment: string, nextSegment: string) =>
	segment === "url" && /^\d+$/.test(nextSegment);

export const setValueByDotPath = (
	target: Record<string, unknown>,
	path: string,
	value: unknown,
) => {
	const segments = path.split(".").filter(Boolean);
	if (segments.length === 0) return;
	if (segments.some((segment) => UNSAFE_PATH_SEGMENTS.has(segment))) {
		return;
	}
	let current: Record<string, unknown> | unknown[] = target;
	segments.forEach((segment, index) => {
		const isLast = index === segments.length - 1;
		if (isLast) {
			if (Array.isArray(current) && /^\d+$/.test(segment)) {
				current[Number(segment)] = value;
			} else {
				(current as Record<string, unknown>)[segment] = value;
			}
			return;
		}

		const nextSegment = segments[index + 1] ?? "";
		const nextContainer = shouldCreateArrayForChild(segment, nextSegment)
			? []
			: {};
		if (Array.isArray(current) && /^\d+$/.test(segment)) {
			const numericSegment = Number(segment);
			if (!current[numericSegment]) {
				current[numericSegment] = nextContainer;
			}
			current = current[numericSegment] as Record<string, unknown> | unknown[];
			return;
		}

		const record = current as Record<string, unknown>;
		if (!record[segment]) {
			record[segment] = nextContainer;
		}
		current = record[segment] as Record<string, unknown> | unknown[];
	});
};

export const applyInboundWebhookMapping = (
	payload: unknown,
	mapping: Record<string, string>,
): Record<string, unknown> => {
	const mapped: Record<string, unknown> = {};
	for (const [target, expression] of Object.entries(mapping)) {
		const value = resolveMappingExpression(payload, expression);
		if (value !== undefined) {
			setValueByDotPath(mapped, target, value);
		}
	}
	return mapped;
};

const stringValue = (value: unknown): string | undefined => {
	if (typeof value === "string" && value.trim()) return value;
	if (typeof value === "number" || typeof value === "boolean")
		return String(value);
	return undefined;
};

const getNested = (value: unknown, path: string): unknown =>
	getValueByDotPath(value, path);

const isHttpsUrl = (value: string): boolean => {
	try {
		return new URL(value).protocol === "https:";
	} catch {
		return false;
	}
};

export const buildWebhookMappingPreview = (
	input: WebhookMappingPreviewInput,
): WebhookMappingPreviewResult => {
	const targetIssues = validateMappingTargets(input.mapping);
	const mapped =
		targetIssues.length === 0
			? applyInboundWebhookMapping(input.samplePayload, input.mapping)
			: {};
	const templateName =
		input.templateName?.trim() || stringValue(mapped.templateName);
	const templateLocale =
		input.templateLocale?.trim() || stringValue(mapped.templateLocale);
	const recipientPhone = stringValue(mapped.to);
	const externalId = stringValue(mapped.externalId) || input.idempotencyKey;
	const parameters = isRecord(mapped.parameters) ? mapped.parameters : {};
	const issues: WebhookMappingValidationIssue[] = [...targetIssues];

	if (!recipientPhone) {
		issues.push({
			field: "recipient",
			code: "missing_recipient",
			message: "Map the recipient phone number from the sample payload.",
		});
	}
	if (!templateName) {
		issues.push({
			field: "templateName",
			code: "missing_template_name",
			message: "Select a template or map the template name from the payload.",
		});
	}
	if (
		templateName &&
		input.allowedTemplateNames &&
		input.allowedTemplateNames.length > 0 &&
		!input.allowedTemplateNames.includes(templateName)
	) {
		issues.push({
			field: "templateName",
			code: "template_not_allowed",
			message: "The resolved template is not in the allowed template list.",
		});
	}

	for (const requirement of input.requirements ?? []) {
		if (!requirement.required) continue;
		const value = getNested(mapped, requirement.target);
		const resolved = stringValue(value);
		if (!resolved) {
			issues.push({
				field: requirement.key,
				code: "missing_required_mapping",
				message: `${requirement.label} must resolve from the sample payload or a literal value.`,
			});
			continue;
		}
		if (requirement.key === "header.document.link" && !isHttpsUrl(resolved)) {
			issues.push({
				field: requirement.key,
				code: "invalid_document_link",
				message: "Document header links must be valid HTTPS URLs.",
			});
		}
	}

	const documentLink = stringValue(
		getNested(mapped, "parameters.header.document.link"),
	);
	if (documentLink && !isHttpsUrl(documentLink)) {
		issues.push({
			field: "header.document.link",
			code: "invalid_document_link",
			message: "Document header links must be valid HTTPS URLs.",
		});
	}

	return {
		ok: issues.length === 0,
		issues,
		preview: {
			actionType: "transactional_template_send",
			...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
			...(input.channelId ? { channelId: input.channelId } : {}),
			templateName,
			templateLocale,
			recipient: {
				phoneE164: recipientPhone,
				...(externalId ? { externalId } : {}),
			},
			variables: parameters,
			idempotencyKey: input.idempotencyKey,
			dryRun: input.dryRun ?? true,
			mapped,
		},
	};
};

export const summarizeTemplateLabel = (
	template: Pick<Template, "name" | "locale" | "prettyName">,
) => `${template.prettyName || template.name} (${template.locale})`;
