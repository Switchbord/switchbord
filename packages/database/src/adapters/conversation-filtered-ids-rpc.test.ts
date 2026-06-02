import { describe, expect, it } from "vitest";
import { listFilteredConversationIdsPage } from "./conversations";

describe("listFilteredConversationIdsPage", () => {
	it("delegates membership filtering and keyset pagination to the bounded RPC", async () => {
		const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
		const admin = {
			rpc(name: string, args: Record<string, unknown>) {
				rpcCalls.push({ name, args });
				return Promise.resolve({
					data: [
						{ conversation_id: "conv-older" },
						{ conversation_id: "conv-oldest" },
					],
					error: null,
				});
			},
		};

		await expect(
			listFilteredConversationIdsPage(admin as never, {
				workspaceId: "workspace-1",
				labelIds: ["label-a", "label-b"],
				assigneeIds: ["operator-1"],
				limit: 40,
				cursor: {
					lastMessageAt: "2026-06-01T12:00:00.000Z",
					id: "conv-cursor",
				},
				includeArchived: false,
				archivedOnly: false,
				groupsOnly: true,
			}),
		).resolves.toEqual(["conv-older", "conv-oldest"]);

		expect(rpcCalls).toEqual([
			{
				name: "list_filtered_conversation_ids",
				args: {
					p_workspace_id: "workspace-1",
					p_label_ids: ["label-a", "label-b"],
					p_assignee_ids: ["operator-1"],
					p_limit: 40,
					p_offset: 0,
					p_cursor_last_message_at: "2026-06-01T12:00:00.000Z",
					p_cursor_id: "conv-cursor",
					p_include_archived: false,
					p_archived_only: false,
					p_groups_only: true,
				},
			},
		]);
	});

	it("passes null arrays and offset pagination for unfiltered optional inputs", async () => {
		const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
		const admin = {
			rpc(name: string, args: Record<string, unknown>) {
				rpcCalls.push({ name, args });
				return Promise.resolve({ data: [], error: null });
			},
		};

		await expect(
			listFilteredConversationIdsPage(admin as never, {
				workspaceId: "workspace-1",
				labelIds: [],
				assigneeIds: [],
				limit: 250,
				offset: 500,
			}),
		).resolves.toEqual([]);

		expect(rpcCalls[0].args).toMatchObject({
			p_label_ids: null,
			p_assignee_ids: null,
			p_limit: 200,
			p_offset: 500,
			p_cursor_last_message_at: null,
			p_cursor_id: null,
			p_include_archived: false,
			p_archived_only: false,
			p_groups_only: false,
		});
	});
});
