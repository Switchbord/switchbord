import { beforeEach, describe, expect, it, vi } from "vitest";
import { ensureChannelForSignal } from "../messages";

const deploymentMode = vi.hoisted(() => ({ singleTenant: true }));
vi.mock("../../deployment-mode", () => ({
	isSingleTenantSelfHosted: vi.fn(async () => deploymentMode.singleTenant),
}));

type Row = Record<string, unknown>;

type TableName = "channels" | "phone_number_routing";
type InsertError = {
	readonly code?: string;
	readonly message: string;
	readonly beforeReturn?: (store: Record<TableName, Row[]>) => void;
};

const buildFakeAdmin = (
	seed: Partial<Record<TableName, Row[]>> = {},
	options: {
		readonly insertErrors?: Partial<Record<TableName, InsertError>>;
		readonly routingUpdateError?: InsertError;
		/** Runs when the routing UPDATE executes (after the ownership read). */
		readonly beforeRoutingUpdate?: (store: Record<TableName, Row[]>) => void;
	} = {},
) => {
	const store: Record<TableName, Row[]> = {
		channels: seed.channels ?? [],
		phone_number_routing: seed.phone_number_routing ?? [],
	};
	const calls = {
		channelsInsert: vi.fn(),
		channelsUpsert: vi.fn(),
		routingInsert: vi.fn(),
		routingUpdate: vi.fn(),
		routingUpsert: vi.fn(),
	};

	const from = (table: TableName) => {
		const rows = store[table];
		const state = {
			filters: [] as Array<[string, unknown]>,
			pendingInsert: null as Row | null,
		};
		const filteredRows = () =>
			rows.filter((row) =>
				state.filters.every(([column, value]) => row[column] === value),
			);
		const insertRow = () => {
			if (!state.pendingInsert) return { data: null, error: null };

			const configuredError = options.insertErrors?.[table];
			if (configuredError) {
				state.pendingInsert = null;
				configuredError.beforeReturn?.(store);
				return { data: null, error: configuredError };
			}

			const conflictColumns =
				table === "channels"
					? ["workspace_id", "phone_number_id"]
					: ["phone_number_id"];
			const duplicate = rows.find((row) =>
				conflictColumns.every(
					(column) => row[column] === state.pendingInsert?.[column],
				),
			);
			if (duplicate) {
				state.pendingInsert = null;
				return {
					data: null,
					error: {
						code: "23505",
						message: `duplicate key value violates ${table}`,
					},
				};
			}
			const created = {
				id: `${table}-${rows.length + 1}`,
				created_at: "2026-07-09T00:00:00.000Z",
				updated_at: "2026-07-09T00:00:00.000Z",
				...state.pendingInsert,
			};
			rows.push(created);
			state.pendingInsert = null;
			return { data: created, error: null };
		};

		const applyUpdate = (patch: Row) => {
			for (const row of filteredRows()) {
				Object.assign(row, patch);
			}
			return filteredRows()[0] ?? null;
		};

		const api = {
			select: vi.fn(() => api),
			eq: vi.fn((column: string, value: unknown) => {
				state.filters.push([column, value]);
				return api;
			}),
			maybeSingle: vi.fn(async () => ({
				data: filteredRows()[0] ?? null,
				error: null,
			})),
			insert: vi.fn((value: unknown) => {
				if (table === "channels") calls.channelsInsert(value);
				else calls.routingInsert(value);
				state.pendingInsert = value as Row;
				return {
					select: vi.fn(() => ({
						single: vi.fn(async () => insertRow()),
						maybeSingle: vi.fn(async () => insertRow()),
					})),
				};
			}),
			update: vi.fn((value: unknown) => {
				if (table === "phone_number_routing") calls.routingUpdate(value);
				const updateBuilder = {
					eq: vi.fn((column: string, filterValue: unknown) => {
						state.filters.push([column, filterValue]);
						return updateBuilder;
					}),
					select: vi.fn(() => ({
						maybeSingle: vi.fn(async () => {
							options.beforeRoutingUpdate?.(store);
							const configuredError = options.routingUpdateError;
							if (configuredError) {
								configuredError.beforeReturn?.(store);
								return { data: null, error: configuredError };
							}
							return {
								data: applyUpdate(value as Row),
								error: null,
							};
						}),
					})),
				};
				return updateBuilder;
			}),
			upsert: vi.fn((value: unknown) => {
				if (table === "channels") calls.channelsUpsert(value);
				else calls.routingUpsert(value);
				throw new Error(
					"hot-path upsert must not be used by ensureChannelForSignal",
				);
			}),
		};

		return api;
	};

	return {
		// biome-ignore lint/suspicious/noExplicitAny: test-only Supabase fake.
		admin: { from: vi.fn(from) } as any,
		calls,
		store,
	};
};

// Discovery (creating the channel and route of a new number) is single-tenant
// self-hosted behaviour; the hosted rules are in the describe block below.
describe("ensureChannelForSignal (single-tenant self-hosted)", () => {
	beforeEach(() => {
		deploymentMode.singleTenant = true;
	});

	it("returns an existing channel without rewriting channel or routing rows", async () => {
		const { admin, calls, store } = buildFakeAdmin({
			channels: [
				{
					id: "ch-existing",
					workspace_id: "ws-1",
					phone_number_id: "1035860172949802",
					phone_number_e164: "+390****0355",
					waba_id: "waba-1",
					display_name: "GB",
					is_active: true,
				},
			],
			phone_number_routing: [
				{
					phone_number_id: "1035860172949802",
					workspace_id: "ws-1",
					channel_id: "ch-existing",
					is_active: true,
				},
			],
		});

		await expect(
			ensureChannelForSignal(admin, "ws-1", {
				phoneNumberId: "1035860172949802",
				displayPhoneNumber: "+390****0355",
				wabaId: "waba-1",
			}),
		).resolves.toBe("ch-existing");

		expect(calls.channelsInsert).not.toHaveBeenCalled();
		expect(calls.channelsUpsert).not.toHaveBeenCalled();
		expect(calls.routingInsert).not.toHaveBeenCalled();
		expect(calls.routingUpsert).not.toHaveBeenCalled();
		expect(store.channels).toHaveLength(1);
		expect(store.phone_number_routing).toHaveLength(1);
	});

	it("inserts missing channel and routing rows only on first discovery", async () => {
		const { admin, calls, store } = buildFakeAdmin();

		const channelId = await ensureChannelForSignal(admin, "ws-1", {
			phoneNumberId: "1035860172949802",
			displayPhoneNumber: "+390****0355",
			wabaId: "waba-1",
		});

		expect(channelId).toBe("channels-1");
		expect(calls.channelsInsert).toHaveBeenCalledTimes(1);
		expect(calls.channelsUpsert).not.toHaveBeenCalled();
		expect(calls.routingInsert).toHaveBeenCalledTimes(1);
		expect(calls.routingUpsert).not.toHaveBeenCalled();
		expect(store.channels).toEqual([
			expect.objectContaining({
				id: "channels-1",
				workspace_id: "ws-1",
				phone_number_id: "1035860172949802",
			}),
		]);
		expect(store.phone_number_routing).toEqual([
			expect.objectContaining({
				phone_number_id: "1035860172949802",
				workspace_id: "ws-1",
				channel_id: "channels-1",
			}),
		]);
	});

	it("handles concurrent channel creation by rereading after a unique conflict", async () => {
		const { admin } = buildFakeAdmin(
			{},
			{
				insertErrors: {
					channels: {
						code: "23505",
						message: "duplicate key value violates unique constraint",
						beforeReturn: (store) => {
							store.channels.push({
								id: "ch-raced",
								workspace_id: "ws-1",
								phone_number_id: "1035860172949802",
							});
							store.phone_number_routing.push({
								phone_number_id: "1035860172949802",
								workspace_id: "ws-1",
								channel_id: "ch-raced",
								is_active: true,
							});
						},
					},
				},
			},
		);

		await expect(
			ensureChannelForSignal(admin, "ws-1", {
				phoneNumberId: "1035860172949802",
			}),
		).resolves.toBe("ch-raced");
	});

	it("handles concurrent channel creation by rereading after a lock timeout", async () => {
		const { admin } = buildFakeAdmin(
			{},
			{
				insertErrors: {
					channels: {
						code: "55P03",
						message: "canceling statement due to lock timeout",
						beforeReturn: (store) => {
							store.channels.push({
								id: "ch-after-lock-timeout",
								workspace_id: "ws-1",
								phone_number_id: "1035860172949802",
							});
							store.phone_number_routing.push({
								phone_number_id: "1035860172949802",
								workspace_id: "ws-1",
								channel_id: "ch-after-lock-timeout",
								is_active: true,
							});
						},
					},
				},
			},
		);

		await expect(
			ensureChannelForSignal(admin, "ws-1", {
				phoneNumberId: "1035860172949802",
			}),
		).resolves.toBe("ch-after-lock-timeout");
	});

	it("does not swallow non-unique channel insert errors", async () => {
		const { admin } = buildFakeAdmin(
			{},
			{
				insertErrors: {
					channels: {
						code: "23514",
						message: "new row violates check constraint",
						beforeReturn: (store) => {
							store.channels.push({
								id: "ch-stale",
								workspace_id: "ws-1",
								phone_number_id: "1035860172949802",
							});
						},
					},
				},
			},
		);

		await expect(
			ensureChannelForSignal(admin, "ws-1", {
				phoneNumberId: "1035860172949802",
			}),
		).rejects.toThrow("new row violates check constraint");
	});

	it("handles concurrent routing creation by rereading after a unique conflict", async () => {
		const { admin } = buildFakeAdmin(
			{
				channels: [
					{
						id: "ch-existing",
						workspace_id: "ws-1",
						phone_number_id: "1035860172949802",
					},
				],
			},
			{
				insertErrors: {
					phone_number_routing: {
						code: "23505",
						message: "duplicate key value violates unique constraint",
						beforeReturn: (store) => {
							store.phone_number_routing.push({
								phone_number_id: "1035860172949802",
								workspace_id: "ws-1",
								channel_id: "ch-existing",
								is_active: true,
							});
						},
					},
				},
			},
		);

		await expect(
			ensureChannelForSignal(admin, "ws-1", {
				phoneNumberId: "1035860172949802",
			}),
		).resolves.toBe("ch-existing");
	});

	it("handles concurrent routing creation by rereading after a lock timeout", async () => {
		const { admin } = buildFakeAdmin(
			{
				channels: [
					{
						id: "ch-existing",
						workspace_id: "ws-1",
						phone_number_id: "1035860172949802",
					},
				],
			},
			{
				insertErrors: {
					phone_number_routing: {
						code: "55P03",
						message: "canceling statement due to lock timeout",
						beforeReturn: (store) => {
							store.phone_number_routing.push({
								phone_number_id: "1035860172949802",
								workspace_id: "ws-1",
								channel_id: "ch-existing",
								is_active: true,
							});
						},
					},
				},
			},
		);

		await expect(
			ensureChannelForSignal(admin, "ws-1", {
				phoneNumberId: "1035860172949802",
			}),
		).resolves.toBe("ch-existing");
	});

	it("rejects another workspace's inactive route before inserting a channel", async () => {
		const { admin, calls } = buildFakeAdmin({
			phone_number_routing: [
				{
					phone_number_id: "1035860172949802",
					workspace_id: "ws-other",
					channel_id: "ch-other",
					is_active: false,
				},
			],
		});

		await expect(
			ensureChannelForSignal(admin, "ws-1", {
				phoneNumberId: "1035860172949802",
			}),
		).rejects.toThrow("workspace_channel_routing_conflict");

		expect(calls.channelsInsert).not.toHaveBeenCalled();
		expect(calls.routingUpdate).not.toHaveBeenCalled();
	});

	it("reactivates an inactive routing row instead of repeatedly inserting", async () => {
		const { admin, calls, store } = buildFakeAdmin({
			channels: [
				{
					id: "ch-existing",
					workspace_id: "ws-1",
					phone_number_id: "1035860172949802",
				},
			],
			phone_number_routing: [
				{
					phone_number_id: "1035860172949802",
					workspace_id: "ws-1",
					channel_id: "ch-old",
					is_active: false,
				},
			],
		});

		await expect(
			ensureChannelForSignal(admin, "ws-1", {
				phoneNumberId: "1035860172949802",
				wabaId: "waba-1",
				displayPhoneNumber: "+390****0355",
			}),
		).resolves.toBe("ch-existing");

		expect(calls.routingInsert).not.toHaveBeenCalled();
		expect(calls.routingUpdate).toHaveBeenCalledWith(
			expect.objectContaining({
				channel_id: "ch-existing",
				is_active: true,
				workspace_id: "ws-1",
			}),
		);
		expect(store.phone_number_routing[0]).toMatchObject({
			channel_id: "ch-existing",
			is_active: true,
			workspace_id: "ws-1",
		});
	});

	it("recovers an inactive-route reactivation after a lock timeout when the winner activates the same channel", async () => {
		const { admin } = buildFakeAdmin(
			{
				channels: [
					{
						id: "ch-existing",
						workspace_id: "ws-1",
						phone_number_id: "1035860172949802",
					},
				],
				phone_number_routing: [
					{
						phone_number_id: "1035860172949802",
						workspace_id: "ws-1",
						channel_id: "ch-old",
						is_active: false,
					},
				],
			},
			{
				routingUpdateError: {
					code: "55P03",
					message: "canceling statement due to lock timeout",
					beforeReturn: (store) => {
						Object.assign(store.phone_number_routing[0], {
							channel_id: "ch-existing",
							is_active: true,
						});
					},
				},
			},
		);

		await expect(
			ensureChannelForSignal(admin, "ws-1", {
				phoneNumberId: "1035860172949802",
			}),
		).resolves.toBe("ch-existing");
	});

	it("does not swallow non-unique routing insert errors", async () => {
		const { admin } = buildFakeAdmin(
			{
				channels: [
					{
						id: "ch-existing",
						workspace_id: "ws-1",
						phone_number_id: "1035860172949802",
					},
				],
			},
			{
				insertErrors: {
					phone_number_routing: {
						code: "23514",
						message: "new row violates check constraint",
						beforeReturn: (store) => {
							store.phone_number_routing.push({
								phone_number_id: "1035860172949802",
								workspace_id: "ws-1",
								channel_id: "ch-existing",
								is_active: true,
							});
						},
					},
				},
			},
		);

		await expect(
			ensureChannelForSignal(admin, "ws-1", {
				phoneNumberId: "1035860172949802",
			}),
		).rejects.toThrow("new row violates check constraint");
	});

	it("does not take over a route another workspace claimed after the ownership read", async () => {
		const { admin, store } = buildFakeAdmin(
			{
				channels: [
					{
						id: "ch-1",
						workspace_id: "ws-1",
						phone_number_id: "1000000000000101",
					},
				],
				phone_number_routing: [
					{
						phone_number_id: "1000000000000101",
						workspace_id: "ws-1",
						channel_id: "ch-old",
						is_active: false,
					},
				],
			},
			{
				beforeRoutingUpdate: (rows) => {
					Object.assign(rows.phone_number_routing[0], {
						workspace_id: "ws-other",
						channel_id: "ch-other",
						is_active: true,
					});
				},
			},
		);

		await expect(
			ensureChannelForSignal(admin, "ws-1", {
				phoneNumberId: "1000000000000101",
			}),
		).rejects.toThrow("workspace_channel_routing_conflict");
		expect(store.phone_number_routing[0]).toMatchObject({
			workspace_id: "ws-other",
			channel_id: "ch-other",
			is_active: true,
		});
	});

	it("rejects an existing route owned by another workspace", async () => {
		const { admin } = buildFakeAdmin({
			channels: [
				{
					id: "ch-1",
					workspace_id: "ws-1",
					phone_number_id: "1035860172949802",
				},
			],
			phone_number_routing: [
				{
					phone_number_id: "1035860172949802",
					workspace_id: "ws-other",
					channel_id: "ch-other",
					is_active: true,
				},
			],
		});

		await expect(
			ensureChannelForSignal(admin, "ws-1", {
				phoneNumberId: "1035860172949802",
			}),
		).rejects.toThrow("workspace_channel_routing_conflict");
	});
});

// F2: a verified delivery (any workspace can set its own signing secret) can
// name any phone number and any WABA. In hosted mode the worker must never
// turn that into a channel or a route, and never store the payload's WABA.
describe("ensureChannelForSignal (hosted: no discovery)", () => {
	const PHONE = "1000000000000101";
	const VICTIM_WABA = "2000000000000101";

	beforeEach(() => {
		deploymentMode.singleTenant = false;
	});

	it("refuses a number the workspace has no channel for: no channel, no route", async () => {
		const { admin, calls, store } = buildFakeAdmin();

		await expect(
			ensureChannelForSignal(admin, "ws-attacker", {
				phoneNumberId: PHONE,
				wabaId: VICTIM_WABA,
			}),
		).rejects.toThrow("signal_phone_not_routed");
		expect(calls.channelsInsert).not.toHaveBeenCalled();
		expect(calls.routingInsert).not.toHaveBeenCalled();
		expect(store.channels).toHaveLength(0);
		expect(store.phone_number_routing).toHaveLength(0);
	});

	it("uses the workspace's existing channel without claiming an unrouted number", async () => {
		const { admin, calls, store } = buildFakeAdmin({
			channels: [{ id: "ch-1", workspace_id: "ws-1", phone_number_id: PHONE }],
		});

		await expect(
			ensureChannelForSignal(admin, "ws-1", {
				phoneNumberId: PHONE,
				wabaId: VICTIM_WABA,
			}),
		).resolves.toBe("ch-1");
		expect(calls.routingInsert).not.toHaveBeenCalled();
		expect(store.phone_number_routing).toHaveLength(0);
	});

	it("still reactivates the workspace's own route, without the payload's WABA", async () => {
		const { admin, calls, store } = buildFakeAdmin({
			channels: [{ id: "ch-1", workspace_id: "ws-1", phone_number_id: PHONE }],
			phone_number_routing: [
				{
					phone_number_id: PHONE,
					workspace_id: "ws-1",
					channel_id: "ch-1",
					waba_id: "2000000000000909",
					is_active: false,
				},
			],
		});

		await expect(
			ensureChannelForSignal(admin, "ws-1", {
				phoneNumberId: PHONE,
				wabaId: VICTIM_WABA,
			}),
		).resolves.toBe("ch-1");
		expect(calls.routingUpdate).toHaveBeenCalledWith(
			expect.not.objectContaining({ waba_id: expect.anything() }),
		);
		expect(store.phone_number_routing[0]).toMatchObject({
			is_active: true,
			waba_id: "2000000000000909",
		});
	});
});

describe("ensureChannelForSignal never stores the payload's WABA", () => {
	it("a self-hosted discovered channel gets the deployment default", async () => {
		deploymentMode.singleTenant = true;
		const { admin, calls } = buildFakeAdmin();

		await ensureChannelForSignal(admin, "ws-1", {
			phoneNumberId: "1000000000000101",
			wabaId: "2000000000000101",
		});

		expect(calls.channelsInsert).toHaveBeenCalledWith(
			expect.not.objectContaining({ waba_id: "2000000000000101" }),
		);
		expect(calls.routingInsert).toHaveBeenCalledWith(
			expect.not.objectContaining({ waba_id: "2000000000000101" }),
		);
	});
});
