import { describe, expect, it } from "vitest";
import { resolveOperatorAccessInSupabase } from "./workspaces";

type WorkspaceMemberRow = {
	readonly user_id: string;
	readonly role: string;
	readonly created_at: string;
	readonly workspaces: {
		readonly id: string;
		readonly slug: string;
		readonly name: string;
		readonly locale: string;
		readonly timezone: string;
	};
};

const createMembership = (
	overrides: Partial<WorkspaceMemberRow> & {
		readonly workspaceId: string;
		readonly slug: string;
	},
): WorkspaceMemberRow => ({
	user_id: "user-1",
	role: "admin",
	created_at: "2026-01-01T00:00:00.000Z",
	workspaces: {
		id: overrides.workspaceId,
		slug: overrides.slug,
		name: overrides.slug,
		locale: "en",
		timezone: "UTC",
	},
	...overrides,
});

const createFakeAdmin = (memberships: readonly WorkspaceMemberRow[]) => {
	class Query {
		private readonly filters: Array<(row: WorkspaceMemberRow) => boolean> = [];
		private orderColumn: keyof WorkspaceMemberRow | null = null;
		private orderAscending = true;

		select() {
			return this;
		}

		eq(column: keyof WorkspaceMemberRow, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		order(
			column: keyof WorkspaceMemberRow,
			options?: { readonly ascending?: boolean },
		) {
			this.orderColumn = column;
			this.orderAscending = options?.ascending ?? true;
			return this;
		}

		// biome-ignore lint/suspicious/noThenProperty: Supabase query builders are thenable; tests model that contract.
		then<
			TResult1 = { data: WorkspaceMemberRow[]; error: null },
			TResult2 = never,
		>(
			onfulfilled?:
				| ((value: {
						data: WorkspaceMemberRow[];
						error: null;
				  }) => TResult1 | PromiseLike<TResult1>)
				| null,
			onrejected?:
				| ((reason: unknown) => TResult2 | PromiseLike<TResult2>)
				| null,
		) {
			let rows = memberships.filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
			if (this.orderColumn) {
				rows = [...rows].sort((left, right) => {
					const leftValue = left[this.orderColumn as keyof WorkspaceMemberRow];
					const rightValue =
						right[this.orderColumn as keyof WorkspaceMemberRow];
					if (leftValue === rightValue) return 0;
					const direction = this.orderAscending ? 1 : -1;
					return leftValue > rightValue ? direction : -direction;
				});
			}
			return Promise.resolve({ data: rows, error: null }).then(
				onfulfilled,
				onrejected,
			);
		}
	}

	return {
		from(table: string) {
			if (table !== "workspace_members") {
				throw new Error(`unexpected table: ${table}`);
			}
			return new Query();
		},
	};
};

describe("resolveOperatorAccessInSupabase", () => {
	it("defaults to the newest membership when no workspace cookie is present", async () => {
		const access = await resolveOperatorAccessInSupabase(
			createFakeAdmin([
				createMembership({
					workspaceId: "ws-old",
					slug: "legacy-workspace",
					created_at: "2026-01-01T00:00:00.000Z",
				}),
				createMembership({
					workspaceId: "ws-new",
					slug: "current-workspace",
					created_at: "2026-05-01T00:00:00.000Z",
				}),
			]) as never,
			{ userId: "user-1", emailConfirmed: true },
		);

		expect(access.status).toBe("active");
		expect(access.workspace?.id).toBe("ws-new");
	});

	it("honors a valid preferred workspace cookie over membership recency", async () => {
		const access = await resolveOperatorAccessInSupabase(
			createFakeAdmin([
				createMembership({
					workspaceId: "ws-old",
					slug: "legacy-workspace",
					created_at: "2026-01-01T00:00:00.000Z",
				}),
				createMembership({
					workspaceId: "ws-new",
					slug: "current-workspace",
					created_at: "2026-05-01T00:00:00.000Z",
				}),
			]) as never,
			{
				userId: "user-1",
				emailConfirmed: true,
				preferredWorkspaceId: "ws-old",
			},
		);

		expect(access.status).toBe("active");
		expect(access.workspace?.id).toBe("ws-old");
	});

	it("ignores stale preferred workspace cookies that are not in memberships", async () => {
		const access = await resolveOperatorAccessInSupabase(
			createFakeAdmin([
				createMembership({
					workspaceId: "ws-old",
					slug: "legacy-workspace",
					created_at: "2026-01-01T00:00:00.000Z",
				}),
				createMembership({
					workspaceId: "ws-new",
					slug: "current-workspace",
					created_at: "2026-05-01T00:00:00.000Z",
				}),
			]) as never,
			{
				userId: "user-1",
				emailConfirmed: true,
				preferredWorkspaceId: "ws-deleted",
			},
		);

		expect(access.status).toBe("active");
		expect(access.workspace?.id).toBe("ws-new");
	});
});
