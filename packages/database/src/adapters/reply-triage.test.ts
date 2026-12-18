import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Database } from "../../types";
import {
	fetchReplyTriageByConversation,
	getReplyTriageSettings,
	isMissingReplyTriageTable,
	isValidReplyTriageModelId,
	listEnabledReplyTriageSettings,
	listReplyTriageCandidates,
	REPLY_TRIAGE_DEFAULT_MODEL,
	saveConversationReplyTriage,
	saveReplyTriageSettings,
} from "./reply-triage";

type Result = {
	data: unknown;
	error: { code?: string; message: string } | null;
};

// A chainable PostgREST stand-in: every filter returns itself; awaiting it,
// or calling maybeSingle/single, resolves to the result set for the table.
const fakeAdmin = (results: Record<string, Result>) => {
	const calls: Array<{ table: string; op: string; args: unknown[] }> = [];
	const from = (table: string) => {
		const result = results[table] ?? { data: [], error: null };
		const builder: Record<string, unknown> = {};
		for (const op of [
			"select",
			"eq",
			"gte",
			"in",
			"order",
			"limit",
			"upsert",
			"update",
			"delete",
		]) {
			builder[op] = (...args: unknown[]) => {
				calls.push({ table, op, args });
				return builder;
			};
		}
		builder.maybeSingle = async () => result;
		builder.single = async () => result;
		// biome-ignore lint/suspicious/noThenProperty: awaited like a supabase-js query builder.
		builder.then = (resolve: (value: Result) => unknown) => resolve(result);
		return builder;
	};
	const rpc = async (name: string, args: unknown) => {
		calls.push({ table: `rpc:${name}`, op: "rpc", args: [args] });
		return results[`rpc:${name}`] ?? { data: [], error: null };
	};
	return {
		admin: { from, rpc } as unknown as SupabaseClient<Database>,
		calls,
	};
};

const missingTable = {
	data: null,
	error: {
		code: "PGRST205",
		message: "Could not find the table 'public.conversation_reply_triage'",
	},
};

describe("reply triage adapter", () => {
	it("recognizes a missing table however PostgREST words it", () => {
		expect(isMissingReplyTriageTable({ code: "42P01" })).toBe(true);
		expect(isMissingReplyTriageTable(missingTable.error)).toBe(true);
		expect(
			isMissingReplyTriageTable({
				message: 'relation "public.inbox_reply_triage_settings" does not exist',
			}),
		).toBe(true);
		expect(isMissingReplyTriageTable({ code: "23505", message: "dup" })).toBe(
			false,
		);
		expect(isMissingReplyTriageTable(null)).toBe(false);
	});

	it("accepts OpenRouter model ids and rejects anything else", () => {
		for (const id of [
			"google/gemini-2.5-flash-lite",
			"typesafe/jev-router",
			"~anthropic/claude-haiku-latest",
			"z-ai/glm-5.3-flash:tee",
		]) {
			expect(isValidReplyTriageModelId(id)).toBe(true);
		}
		for (const id of ["gpt", "a/b c", "../etc/passwd", "a//b", ""]) {
			expect(isValidReplyTriageModelId(id)).toBe(false);
		}
	});

	it("reports the feature unavailable, with defaults, before the migration", async () => {
		const { admin } = fakeAdmin({ inbox_reply_triage_settings: missingTable });
		await expect(getReplyTriageSettings(admin, "ws-1")).resolves.toMatchObject({
			available: false,
			settings: {
				enabled: false,
				model: REPLY_TRIAGE_DEFAULT_MODEL,
				contextMessages: 5,
			},
		});
		await expect(listEnabledReplyTriageSettings(admin)).resolves.toEqual({
			available: false,
			settings: [],
		});
		await expect(
			saveReplyTriageSettings(admin, {
				workspaceId: "ws-1",
				enabled: true,
				model: REPLY_TRIAGE_DEFAULT_MODEL,
				contextMessages: 5,
				userId: null,
			}),
		).rejects.toThrow("reply_triage_migration_required");
	});

	it("never breaks inbox hydration when the table is missing", async () => {
		const { admin } = fakeAdmin({ conversation_reply_triage: missingTable });
		const result = await fetchReplyTriageByConversation(admin, "ws-1", [
			"conv-1",
		]);
		expect(result.size).toBe(0);
	});

	it("lists candidates through the SQL function, with the latest message, without groups", async () => {
		const rpcRow = (overrides: Record<string, unknown>) => ({
			conversation_id: "conv",
			last_message_at: "2026-12-18T10:00:00+00:00",
			metadata: {},
			latest_message_id: "m-1",
			latest_direction: "inbound",
			latest_created_at: "2026-12-18T09:59:58+00:00",
			latest_updated_at: "2026-12-18T10:00:00+00:00",
			previous_message_id: null,
			previous_message_created_at: null,
			previous_last_message_at: null,
			previous_needs_reply: null,
			previous_reason: null,
			previous_model: null,
			previous_classified_at: null,
			...overrides,
		});
		const { admin, calls } = fakeAdmin({
			"rpc:list_reply_triage_candidates": {
				data: [
					rpcRow({ conversation_id: "new" }),
					rpcRow({
						conversation_id: "moved",
						previous_message_id: "m-old",
						previous_message_created_at: "2026-12-18T09:00:00+00:00",
						previous_last_message_at: "2026-12-18T09:00:00+00:00",
						previous_needs_reply: true,
						previous_reason: "Asks",
						previous_model: "x/y",
						previous_classified_at: "2026-12-18T09:00:05+00:00",
					}),
					rpcRow({
						conversation_id: "group",
						metadata: { conversationType: "group" },
					}),
					rpcRow({ conversation_id: "system-only", latest_message_id: null }),
				],
				error: null,
			},
		});

		const candidates = await listReplyTriageCandidates(admin, {
			workspaceId: "ws-1",
			since: "2026-12-17T10:00:00.000Z",
			limit: 500,
			exclude: (row) =>
				(row.metadata as { conversationType?: string })?.conversationType ===
				"group",
		});

		expect(calls[0]).toMatchObject({
			table: "rpc:list_reply_triage_candidates",
			args: [
				{
					p_workspace_id: "ws-1",
					p_since: "2026-12-17T10:00:00.000Z",
					p_limit: 500,
				},
			],
		});
		expect(candidates.map((candidate) => candidate.conversationId)).toEqual([
			"new",
			"moved",
			"system-only",
		]);
		expect(candidates[0]?.latest).toEqual({
			id: "m-1",
			direction: "inbound",
			createdAt: "2026-12-18T09:59:58+00:00",
			storedAt: "2026-12-18T10:00:00+00:00",
		});
		expect(candidates[1]?.previous).toMatchObject({
			messageId: "m-old",
			messageCreatedAt: "2026-12-18T09:00:00+00:00",
			needsReply: true,
		});
		expect(candidates[2]?.latest).toBeNull();
	});

	it("writes answers in one upsert, scoped to the workspace", async () => {
		const { admin, calls } = fakeAdmin({});
		await saveConversationReplyTriage(admin, "ws-1", [
			{
				conversationId: "a",
				messageId: "m-a",
				messageCreatedAt: "2026-12-18T10:00:00Z",
				lastMessageAt: "2026-12-18T10:00:00Z",
				needsReply: true,
				reason: `  ${"x".repeat(300)}  `,
				model: "x/y",
			},
			{
				conversationId: "b",
				messageId: "m-b",
				messageCreatedAt: "2026-12-18T10:00:00Z",
				lastMessageAt: "2026-12-18T10:00:00Z",
				needsReply: false,
				reason: "",
				model: null,
			},
		]);
		const upserts = calls.filter((call) => call.op === "upsert");
		expect(upserts).toHaveLength(1);
		const rows = upserts[0]?.args[0] as Array<Record<string, unknown>>;
		expect(rows.map((row) => row.workspace_id)).toEqual(["ws-1", "ws-1"]);
		expect((rows[0]?.reason as string).length).toBe(200);
		expect(rows[1]?.reason).toBeNull();
	});

	it("clears every stored answer when the feature is turned off", async () => {
		const settingsRow = {
			workspace_id: "ws-1",
			enabled: false,
			model: REPLY_TRIAGE_DEFAULT_MODEL,
			context_messages: 5,
			last_success_at: null,
			last_error: null,
			last_error_at: null,
			updated_at: "2026-12-18T10:00:00Z",
		};
		const { admin, calls } = fakeAdmin({
			inbox_reply_triage_settings: { data: settingsRow, error: null },
		});
		await saveReplyTriageSettings(admin, {
			workspaceId: "ws-1",
			enabled: false,
			model: REPLY_TRIAGE_DEFAULT_MODEL,
			contextMessages: 5,
			userId: "user-1",
		});
		const deletes = calls.filter(
			(call) =>
				call.table === "conversation_reply_triage" && call.op === "delete",
		);
		expect(deletes).toHaveLength(1);
		expect(calls).toContainEqual({
			table: "conversation_reply_triage",
			op: "eq",
			args: ["workspace_id", "ws-1"],
		});
	});
});
