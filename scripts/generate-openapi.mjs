#!/usr/bin/env node
/**
 * generate-openapi.mjs
 *
 * Generates apps/docs/api-reference/openapi.json from the canonical route
 * definitions listed below. Run via:
 *
 *   node scripts/generate-openapi.mjs
 *   pnpm --filter docs openapi:generate
 *
 * CI workflow (docs-openapi-sync.yml) runs this on push to main when
 * apps/api/** changes and opens a PR if the spec diverges.
 */
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..");
const outPath = resolve(repoRoot, "apps/docs/api-reference/openapi.json");

// ──────────────────────────────────────────────────────────────────────────────
// Shared components
// ──────────────────────────────────────────────────────────────────────────────

const errorSchema = {
	type: "object",
	required: ["error"],
	properties: { error: { type: "string" } },
};

const paginationSchema = {
	type: "object",
	required: ["limit", "offset"],
	properties: {
		limit: { type: "integer", minimum: 1, maximum: 250 },
		offset: { type: "integer", minimum: 0 },
	},
};

const paginationParams = [
	{
		name: "limit",
		in: "query",
		schema: { type: "integer", default: 50, minimum: 1, maximum: 250 },
		description: "Maximum number of records to return.",
	},
	{
		name: "offset",
		in: "query",
		schema: { type: "integer", default: 0, minimum: 0 },
		description: "Number of records to skip.",
	},
];

const authError = {
	401: {
		description: "Missing or malformed Authorization header.",
		content: { "application/json": { schema: errorSchema } },
	},
	403: {
		description: "Invalid API key or insufficient scope.",
		content: { "application/json": { schema: errorSchema } },
	},
	429: {
		description: "Rate limit exceeded.",
		content: { "application/json": { schema: errorSchema } },
	},
};

// ──────────────────────────────────────────────────────────────────────────────
// Domain schemas
// ──────────────────────────────────────────────────────────────────────────────

const ContactSchema = {
	type: "object",
	properties: {
		id: { type: "string", format: "uuid" },
		workspace_id: { type: "string", format: "uuid" },
		phone: { type: "string", example: "+14155550100" },
		display_name: { type: "string", nullable: true },
		opt_out: { type: "boolean" },
		created_at: { type: "string", format: "date-time" },
		updated_at: { type: "string", format: "date-time" },
	},
};

const ConversationSchema = {
	type: "object",
	properties: {
		id: { type: "string", format: "uuid" },
		workspace_id: { type: "string", format: "uuid" },
		contact_id: { type: "string", format: "uuid" },
		status: {
			type: "string",
			enum: ["open", "closed", "pending"],
		},
		assignee_id: { type: "string", format: "uuid", nullable: true },
		last_message_at: { type: "string", format: "date-time", nullable: true },
		created_at: { type: "string", format: "date-time" },
	},
};

const MessageSchema = {
	type: "object",
	properties: {
		id: { type: "string", format: "uuid" },
		conversation_id: { type: "string", format: "uuid" },
		direction: { type: "string", enum: ["inbound", "outbound"] },
		status: {
			type: "string",
			enum: [
				"draft",
				"queued",
				"accepted",
				"sent",
				"delivered",
				"read",
				"failed",
			],
		},
		body: { type: "string", nullable: true },
		template_name: { type: "string", nullable: true },
		send_mode: {
			type: "string",
			enum: ["freeform", "template", "interactive", "media"],
			nullable: true,
		},
		created_at: { type: "string", format: "date-time" },
	},
};

const TemplateSchema = {
	type: "object",
	properties: {
		id: { type: "string", format: "uuid" },
		workspace_id: { type: "string", format: "uuid" },
		name: { type: "string" },
		language: { type: "string", example: "en_US" },
		status: {
			type: "string",
			enum: ["APPROVED", "PENDING", "REJECTED", "PAUSED"],
		},
		category: { type: "string" },
		components: { type: "array", items: { type: "object" } },
		created_at: { type: "string", format: "date-time" },
	},
};

const BroadcastSchema = {
	type: "object",
	properties: {
		id: { type: "string", format: "uuid" },
		name: { type: "string" },
		audience: { type: "string" },
		status: {
			type: "string",
			enum: ["draft", "scheduled", "running", "paused", "completed"],
		},
		sendStartAt: { type: "string", format: "date-time", nullable: true },
		messageTemplate: { type: "string" },
		sentCount: { type: "integer", minimum: 0 },
		deliveredCount: { type: "integer", minimum: 0 },
		failedCount: { type: "integer", minimum: 0 },
		metadata: { type: "object", additionalProperties: true },
	},
};

const ConsentEventSchema = {
	type: "object",
	properties: {
		id: { type: "string", format: "uuid" },
		workspaceId: { type: "string", format: "uuid" },
		contactId: { type: "string", format: "uuid" },
		channelId: { type: "string", format: "uuid", nullable: true },
		eventType: {
			type: "string",
			enum: ["opted_in", "opted_out", "reconfirmed", "expired"],
		},
		source: {
			type: "string",
			enum: [
				"keyword",
				"api",
				"import",
				"ui",
				"inbound_message",
				"campaign_button",
			],
		},
		actor: { type: "string", nullable: true },
		metadata: { type: "object", additionalProperties: true },
		createdAt: { type: "string", format: "date-time" },
	},
};

// ──────────────────────────────────────────────────────────────────────────────
// Spec
// ──────────────────────────────────────────────────────────────────────────────

const spec = {
	openapi: "3.1.0",
	info: {
		title: "Switchbord API",
		version: "1.0.0",
		description:
			"Public REST API for the Switchbord WhatsApp operations platform. Authenticate with a Bearer API key (`Authorization: Bearer sk_live_...`).",
		contact: {
			name: "Switchbord",
			url: "https://switchbord.ai",
		},
		license: {
			name: "Apache 2.0",
			url: "https://www.apache.org/licenses/LICENSE-2.0",
		},
	},
	servers: [
		{
			url: "https://api.switchbord.ai",
			description: "Production",
		},
	],
	security: [{ bearerAuth: [] }],
	components: {
		securitySchemes: {
			bearerAuth: {
				type: "http",
				scheme: "bearer",
				bearerFormat: "API Key",
				description:
					"API key with the appropriate scope. Create keys in the Switchbord settings panel.",
			},
		},
		schemas: {
			Contact: ContactSchema,
			Conversation: ConversationSchema,
			Message: MessageSchema,
			Template: TemplateSchema,
			Broadcast: BroadcastSchema,
			ConsentEvent: ConsentEventSchema,
			Pagination: paginationSchema,
			Error: errorSchema,
		},
	},
	paths: {
		// ── Contacts ─────────────────────────────────────────────────────────
		"/api/v1/contacts": {
			get: {
				operationId: "listContacts",
				summary: "List contacts",
				description: "Returns a paginated list of contacts for the workspace.",
				tags: ["Contacts"],
				security: [{ bearerAuth: [] }],
				parameters: paginationParams,
				responses: {
					200: {
						description: "Paginated contact list.",
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["data", "pagination"],
									properties: {
										data: {
											type: "array",
											items: { $ref: "#/components/schemas/Contact" },
										},
										pagination: { $ref: "#/components/schemas/Pagination" },
									},
								},
							},
						},
					},
					...authError,
				},
			},
		},
		"/api/v1/contacts/{contactId}": {
			get: {
				operationId: "getContact",
				summary: "Get contact",
				description: "Returns a single contact by ID.",
				tags: ["Contacts"],
				security: [{ bearerAuth: [] }],
				parameters: [
					{
						name: "contactId",
						in: "path",
						required: true,
						schema: { type: "string", format: "uuid" },
					},
				],
				responses: {
					200: {
						description: "Contact object.",
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["data"],
									properties: {
										data: { $ref: "#/components/schemas/Contact" },
									},
								},
							},
						},
					},
					404: {
						description: "Contact not found.",
						content: {
							"application/json": { schema: errorSchema },
						},
					},
					...authError,
				},
			},
		},
		"/api/v1/contacts/{contactId}/consent": {
			get: {
				operationId: "listContactConsentHistory",
				summary: "List contact consent history",
				description:
					"Returns consent ledger events for a contact. Requires `data_read` scope.",
				tags: ["Contacts", "Consent"],
				security: [{ bearerAuth: [] }],
				parameters: [
					{
						name: "contactId",
						in: "path",
						required: true,
						schema: { type: "string", format: "uuid" },
					},
				],
				responses: {
					200: {
						description: "Consent event history.",
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["history"],
									properties: {
										history: {
											type: "array",
											items: {
												$ref: "#/components/schemas/ConsentEvent",
											},
										},
									},
								},
							},
						},
					},
					...authError,
				},
			},
			post: {
				operationId: "recordContactConsentEvent",
				summary: "Record contact consent event",
				description:
					"Records an API-origin consent opt-in or opt-out event for a contact. Requires `data_write` scope.",
				tags: ["Contacts", "Consent"],
				security: [{ bearerAuth: [] }],
				parameters: [
					{
						name: "contactId",
						in: "path",
						required: true,
						schema: { type: "string", format: "uuid" },
					},
				],
				requestBody: {
					required: true,
					content: {
						"application/json": {
							schema: {
								type: "object",
								required: ["eventType"],
								properties: {
									eventType: {
										type: "string",
										enum: ["opted_in", "opted_out"],
									},
									source: { type: "string", enum: ["api"] },
									metadata: { type: "object", additionalProperties: true },
								},
							},
							examples: {
								optIn: {
									summary: "Record an opt-in",
									value: {
										eventType: "opted_in",
										metadata: { sourceSystem: "crm" },
									},
								},
							},
						},
					},
				},
				responses: {
					201: {
						description: "Consent event recorded.",
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["data"],
									properties: {
										data: { $ref: "#/components/schemas/ConsentEvent" },
									},
								},
							},
						},
					},
					400: {
						description: "Invalid JSON or request body.",
						content: { "application/json": { schema: errorSchema } },
					},
					...authError,
				},
			},
		},
		// ── Conversations ─────────────────────────────────────────────────────
		"/api/v1/conversations": {
			get: {
				operationId: "listConversations",
				summary: "List conversations",
				description:
					"Returns a paginated list of conversations for the workspace.",
				tags: ["Conversations"],
				security: [{ bearerAuth: [] }],
				parameters: paginationParams,
				responses: {
					200: {
						description: "Paginated conversation list.",
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["data", "pagination"],
									properties: {
										data: {
											type: "array",
											items: {
												$ref: "#/components/schemas/Conversation",
											},
										},
										pagination: { $ref: "#/components/schemas/Pagination" },
									},
								},
							},
						},
					},
					...authError,
				},
			},
		},
		"/api/v1/conversations/{conversationId}": {
			get: {
				operationId: "getConversation",
				summary: "Get conversation",
				description: "Returns a single conversation with its messages.",
				tags: ["Conversations"],
				security: [{ bearerAuth: [] }],
				parameters: [
					{
						name: "conversationId",
						in: "path",
						required: true,
						schema: { type: "string", format: "uuid" },
					},
				],
				responses: {
					200: {
						description: "Conversation object.",
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["data"],
									properties: {
										data: { $ref: "#/components/schemas/Conversation" },
									},
								},
							},
						},
					},
					404: {
						description: "Conversation not found.",
						content: { "application/json": { schema: errorSchema } },
					},
					...authError,
				},
			},
		},
		// ── Messages ─────────────────────────────────────────────────────────
		"/api/v1/messages": {
			get: {
				operationId: "listMessages",
				summary: "List messages",
				description: "Returns a paginated list of messages for a conversation.",
				tags: ["Messages"],
				security: [{ bearerAuth: [] }],
				parameters: [
					{
						name: "conversationId",
						in: "query",
						required: true,
						schema: { type: "string", format: "uuid" },
						description: "ID of the conversation to list messages for.",
					},
					...paginationParams,
				],
				responses: {
					200: {
						description: "Paginated message list.",
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["data", "pagination"],
									properties: {
										data: {
											type: "array",
											items: { $ref: "#/components/schemas/Message" },
										},
										pagination: { $ref: "#/components/schemas/Pagination" },
									},
								},
							},
						},
					},
					400: {
						description: "Missing required `conversationId`.",
						content: { "application/json": { schema: errorSchema } },
					},
					...authError,
				},
			},
			post: {
				operationId: "sendMessage",
				summary: "Send message",
				description:
					"Enqueues an outbound message to be delivered via WhatsApp Cloud API.",
				tags: ["Messages"],
				security: [{ bearerAuth: [] }],
				requestBody: {
					required: true,
					content: {
						"application/json": {
							schema: {
								type: "object",
								required: ["conversationId"],
								properties: {
									conversationId: {
										type: "string",
										format: "uuid",
										description: "ID of the conversation to send to.",
									},
									text: {
										type: "string",
										description:
											"Freeform message body. Required when `sendMode` is `freeform` (default).",
									},
									sendMode: {
										type: "string",
										enum: ["freeform", "template"],
										default: "freeform",
									},
									templateName: {
										type: "string",
										description:
											"Approved template name. Required when `sendMode` is `template`.",
									},
								},
							},
							examples: {
								freeform: {
									summary: "Send a freeform text message",
									value: {
										conversationId: "b1c2d3e4-...",
										text: "Hello, how can I help?",
										sendMode: "freeform",
									},
								},
								template: {
									summary: "Send an approved template",
									value: {
										conversationId: "b1c2d3e4-...",
										sendMode: "template",
										templateName: "hello_world",
									},
								},
							},
						},
					},
				},
				responses: {
					201: {
						description: "Message accepted and enqueued.",
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["data"],
									properties: {
										data: { $ref: "#/components/schemas/Message" },
									},
								},
							},
						},
					},
					400: {
						description: "Validation error (missing body or conversationId).",
						content: { "application/json": { schema: errorSchema } },
					},
					422: {
						description:
							"Send eligibility check failed (opt-out or outside 24h window).",
						content: { "application/json": { schema: errorSchema } },
					},
					...authError,
				},
			},
		},
		// ── Templates ─────────────────────────────────────────────────────────
		"/api/v1/templates": {
			get: {
				operationId: "listTemplates",
				summary: "List templates",
				description:
					"Returns a paginated list of WhatsApp message templates synced from Meta.",
				tags: ["Templates"],
				security: [{ bearerAuth: [] }],
				parameters: paginationParams,
				responses: {
					200: {
						description: "Paginated template list.",
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["data", "pagination"],
									properties: {
										data: {
											type: "array",
											items: { $ref: "#/components/schemas/Template" },
										},
										pagination: { $ref: "#/components/schemas/Pagination" },
									},
								},
							},
						},
					},
					...authError,
				},
			},
		},
		// ── Broadcasts ───────────────────────────────────────────────────────
		"/api/v1/broadcasts": {
			get: {
				operationId: "listBroadcasts",
				summary: "List broadcasts",
				description:
					"Returns all broadcast campaigns for the workspace. Requires `data_read` scope.",
				tags: ["Broadcasts"],
				security: [{ bearerAuth: [] }],
				responses: {
					200: {
						description: "Broadcast list.",
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["data"],
									properties: {
										data: {
											type: "array",
											items: { $ref: "#/components/schemas/Broadcast" },
										},
									},
								},
							},
						},
					},
					...authError,
				},
			},
			post: {
				operationId: "createBroadcast",
				summary: "Create broadcast",
				description:
					"Creates a broadcast campaign for the workspace. Requires `data_write` scope.",
				tags: ["Broadcasts"],
				security: [{ bearerAuth: [] }],
				requestBody: {
					required: true,
					content: {
						"application/json": {
							schema: {
								type: "object",
								required: ["name"],
								properties: {
									name: { type: "string", minLength: 1 },
									channel_id: { type: "string", minLength: 1 },
									template_id: { type: "string", nullable: true },
									audience: { type: "string" },
									send_start_at: {
										type: "string",
										format: "date-time",
										nullable: true,
									},
								},
							},
							examples: {
								draft: {
									summary: "Create a draft broadcast",
									value: {
										name: "Spring promo",
										audience: "all_subscribers",
									},
								},
							},
						},
					},
				},
				responses: {
					201: {
						description: "Broadcast campaign created.",
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["data"],
									properties: {
										data: { $ref: "#/components/schemas/Broadcast" },
									},
								},
							},
						},
					},
					400: {
						description: "Invalid request body.",
						content: { "application/json": { schema: errorSchema } },
					},
					...authError,
				},
			},
		},
		"/api/v1/broadcasts/{broadcastId}": {
			get: {
				operationId: "getBroadcast",
				summary: "Get broadcast",
				description:
					"Returns a single broadcast campaign. Requires `data_read` scope.",
				tags: ["Broadcasts"],
				security: [{ bearerAuth: [] }],
				parameters: [
					{
						name: "broadcastId",
						in: "path",
						required: true,
						schema: { type: "string", format: "uuid" },
					},
				],
				responses: {
					200: {
						description: "Broadcast campaign.",
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["data"],
									properties: {
										data: { $ref: "#/components/schemas/Broadcast" },
									},
								},
							},
						},
					},
					404: {
						description: "Broadcast not found.",
						content: { "application/json": { schema: errorSchema } },
					},
					...authError,
				},
			},
			patch: {
				operationId: "updateBroadcastAction",
				summary: "Launch or pause broadcast",
				description:
					"Launches or pauses a broadcast campaign. Requires `data_write` scope.",
				tags: ["Broadcasts"],
				security: [{ bearerAuth: [] }],
				parameters: [
					{
						name: "broadcastId",
						in: "path",
						required: true,
						schema: { type: "string", format: "uuid" },
					},
				],
				requestBody: {
					required: true,
					content: {
						"application/json": {
							schema: {
								type: "object",
								required: ["action"],
								properties: {
									action: { type: "string", enum: ["launch", "pause"] },
								},
							},
						},
					},
				},
				responses: {
					200: {
						description: "Updated broadcast campaign.",
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["data"],
									properties: {
										data: { $ref: "#/components/schemas/Broadcast" },
									},
								},
							},
						},
					},
					400: {
						description: "Invalid action.",
						content: { "application/json": { schema: errorSchema } },
					},
					...authError,
				},
			},
		},
		// ── API Keys (management) ─────────────────────────────────────────────
		"/api/v1/keys": {
			get: {
				operationId: "listApiKeys",
				summary: "List API keys",
				description:
					"Returns API keys for the workspace. Requires `management` scope.",
				tags: ["API Keys"],
				security: [{ bearerAuth: [] }],
				responses: {
					200: {
						description: "API key list.",
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["keys"],
									properties: {
										keys: {
											type: "array",
											items: {
												type: "object",
												properties: {
													id: { type: "string", format: "uuid" },
													name: { type: "string" },
													scope: {
														type: "string",
														enum: [
															"management",
															"data_read",
															"data_write",
															"webhook",
														],
													},
													revoked: { type: "boolean" },
													created_at: {
														type: "string",
														format: "date-time",
													},
													expires_at: {
														type: "string",
														format: "date-time",
														nullable: true,
													},
												},
											},
										},
									},
								},
							},
						},
					},
					...authError,
				},
			},
			post: {
				operationId: "createApiKey",
				summary: "Create API key",
				description:
					"Creates a new API key. Requires `management` scope. The full key is returned only once.",
				tags: ["API Keys"],
				security: [{ bearerAuth: [] }],
				requestBody: {
					required: true,
					content: {
						"application/json": {
							schema: {
								type: "object",
								required: ["name", "scope"],
								properties: {
									name: { type: "string", minLength: 1 },
									scope: {
										type: "string",
										enum: ["management", "data_read", "data_write", "webhook"],
									},
									expiresAt: {
										type: "string",
										format: "date-time",
										description: "Optional expiry. Omit for non-expiring keys.",
									},
								},
							},
						},
					},
				},
				responses: {
					200: {
						description:
							"Key created. `fullKey` is the raw secret — store it securely, it will not be shown again.",
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["key", "fullKey"],
									properties: {
										key: { type: "object" },
										fullKey: {
											type: "string",
											description: "The raw API key. Store securely.",
										},
									},
								},
							},
						},
					},
					400: {
						description: "Missing or invalid fields.",
						content: { "application/json": { schema: errorSchema } },
					},
					...authError,
				},
			},
		},
		"/api/v1/keys/{keyId}": {
			delete: {
				operationId: "revokeApiKey",
				summary: "Revoke or delete API key",
				description:
					"Soft-revokes a key (default) or hard-deletes it (`?mode=delete`). Requires `management` scope.",
				tags: ["API Keys"],
				security: [{ bearerAuth: [] }],
				parameters: [
					{
						name: "keyId",
						in: "path",
						required: true,
						schema: { type: "string", format: "uuid" },
					},
					{
						name: "mode",
						in: "query",
						schema: { type: "string", enum: ["revoke", "delete"] },
						description: "Default is `revoke`. Pass `delete` to hard-delete.",
					},
				],
				responses: {
					200: {
						description: "Key revoked or deleted.",
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: { success: { type: "boolean" } },
								},
							},
						},
					},
					404: {
						description: "Key not found.",
						content: { "application/json": { schema: errorSchema } },
					},
					...authError,
				},
			},
		},
	},
};

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(spec, null, 2)}\n`);
console.log(`Wrote OpenAPI 3.1.0 spec to ${outPath}`);
console.log(
	`  ${Object.keys(spec.paths).length} paths, ${Object.keys(spec.components.schemas).length} schemas`,
);

const apiPublicPath = resolve(repoRoot, "apps/api/public/openapi.json");
mkdirSync(dirname(apiPublicPath), { recursive: true });
copyFileSync(outPath, apiPublicPath);
console.log(`Copied openapi.json to apps/api/public/`);
