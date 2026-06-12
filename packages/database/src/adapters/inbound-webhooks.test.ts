import { describe, expect, it, vi } from "vitest";
import {
	hashInboundWebhookSecret,
	INBOUND_WEBHOOK_SIGNATURE_TOLERANCE_SECONDS,
	mapInboundWebhookConfigRow,
	mapInboundWebhookPayload,
	processInboundWebhookInSupabase,
	signInboundWebhookPayload,
	verifyInboundWebhookSecretHash,
	verifyInboundWebhookSignature,
} from "./inbound-webhooks";

type Row = Record<string, unknown>;

type FakeDb = {
	inbound_webhook_configs: Row[];
	inbound_webhook_runs: Row[];
	workflow_definitions: Row[];
	workflow_runs: Row[];
	workflow_run_steps: Row[];
};

const now = "2026-06-07T10:00:00.000Z";

const createFakeDb = (overrides: Partial<FakeDb> = {}): FakeDb => ({
	inbound_webhook_configs: [],
	inbound_webhook_runs: [],
	workflow_definitions: [],
	workflow_runs: [],
	workflow_run_steps: [],
	...overrides,
});

const createConfigRow = (overrides: Row = {}): Row => ({
	id: "cfg-1",
	workspace_id: "ws-1",
	name: "Option expiry",
	slug: "option-expiry",
	secret_hash: hashInboundWebhookSecret("whsec_test_secret"),
	secret_prefix: "whsec_test",
	is_enabled: true,
	action_type: "transactional_template_send",
	channel_id: null,
	template_name: "option_expiry",
	template_locale: "it",
	mapping: {
		to: "customer.phone",
		templateName: "literal:option_expiry",
		templateLocale: "literal:it",
		"parameters.body.1": "reservation.code",
		externalId: "event.id",
	},
	allowed_template_names: ["option_expiry"],
	dry_run: true,
	created_by: "user-1",
	created_at: now,
	updated_at: now,
	last_triggered_at: null,
	workflow_id: null,
	...overrides,
});

const createWorkflowRow = (overrides: Row = {}): Row => ({
	id: "workflow-1",
	workspace_id: "ws-1",
	name: "Option expiry workflow",
	description: null,
	status: "draft",
	trigger_type: "webhook",
	trigger_config: {},
	definition: {
		actions: [
			{
				type: "send_template",
				label: "Send option expiry",
				mapping: {
					to: "customer.phone",
					templateName: "literal:option_expiry",
					templateLocale: "literal:it",
					"parameters.body.1": "reservation.code",
				},
			},
		],
	},
	created_by: "user-1",
	created_at: now,
	updated_at: now,
	published_at: null,
	...overrides,
});

const createFakeAdmin = (db: FakeDb) => {
	let nextInboundRunId = 1;
	let nextWorkflowRunId = 1;
	let nextStepId = 1;

	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private pendingInsert: Row | null = null;
		private pendingUpdate: Row | null = null;

		constructor(private readonly table: keyof FakeDb) {}

		select(_columns = "*") {
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		insert(row: Row) {
			this.pendingInsert = row;
			return this;
		}

		update(row: Row) {
			this.pendingUpdate = row;
			return this;
		}

		maybeSingle() {
			if (this.pendingUpdate) {
				return Promise.resolve({
					data: this.updateRows()[0] ?? null,
					error: null,
				});
			}
			return Promise.resolve({ data: this.rows()[0] ?? null, error: null });
		}

		single() {
			return this.executeSingle();
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builder intentionally supports awaitable chains.
		then<TResult1 = { data: Row[]; error: null }, TResult2 = never>(
			onfulfilled?:
				| ((value: {
						data: Row[] | Row | null;
						error: { message: string } | null;
				  }) => TResult1 | PromiseLike<TResult1>)
				| null,
			onrejected?:
				| ((reason: unknown) => TResult2 | PromiseLike<TResult2>)
				| null,
		): Promise<TResult1 | TResult2> {
			return this.executeMany().then(onfulfilled, onrejected);
		}

		private executeSingle() {
			if (this.pendingInsert) {
				const duplicate = this.duplicateErrorForInsert(this.pendingInsert);
				if (duplicate) {
					return Promise.resolve({ data: null, error: duplicate });
				}
				const inserted = this.insertRow(this.pendingInsert);
				this.pendingInsert = null;
				return Promise.resolve({ data: inserted, error: null });
			}
			if (this.pendingUpdate) {
				const updated = this.updateRows()[0] ?? null;
				return Promise.resolve({ data: updated, error: null });
			}
			return Promise.resolve({ data: this.rows()[0] ?? null, error: null });
		}

		private executeMany() {
			if (this.pendingUpdate) {
				return Promise.resolve({ data: this.updateRows(), error: null });
			}
			return Promise.resolve({ data: this.rows(), error: null });
		}

		private duplicateErrorForInsert(row: Row) {
			if (
				this.table === "inbound_webhook_runs" &&
				row.idempotency_key &&
				row.signature_valid === true &&
				db.inbound_webhook_runs.some(
					(existing) =>
						existing.config_id === row.config_id &&
						existing.idempotency_key === row.idempotency_key &&
						existing.signature_valid === true,
				)
			) {
				return { message: "duplicate key value violates unique constraint" };
			}
			return null;
		}

		private insertRow(row: Row) {
			const idPrefix =
				this.table === "workflow_run_steps"
					? `workflow-step-${nextStepId++}`
					: this.table === "workflow_runs"
						? `workflow-run-${nextWorkflowRunId++}`
						: `run-${nextInboundRunId++}`;
			const inserted = {
				id: idPrefix,
				created_at: now,
				...row,
			};
			db[this.table].push(inserted);
			return { ...inserted };
		}

		private updateRows() {
			const updated: Row[] = [];
			db[this.table] = db[this.table].map((row) => {
				if (!this.filters.every((filter) => filter(row))) return row;
				const next = { ...row, ...this.pendingUpdate };
				updated.push(next);
				return next;
			});
			this.pendingUpdate = null;
			return updated.map((row) => ({ ...row }));
		}

		private rows() {
			return db[this.table]
				.filter((row) => this.filters.every((filter) => filter(row)))
				.map((row) => ({ ...row }));
		}
	}

	return {
		from(table: keyof FakeDb) {
			return new Query(table);
		},
	};
};

const signedHeaders = (rawBody: string, idempotencyKey = "evt-1") =>
	new Headers({
		"x-switchbord-signature": signInboundWebhookPayload(
			"whsec_test_secret",
			rawBody,
			1_777_728_000,
		),
		"idempotency-key": idempotencyKey,
	});

describe("inbound webhook adapter", () => {
	it("signs and verifies timestamped payloads with HMAC SHA-256", () => {
		const secret = "whsec_test_secret";
		const rawBody = JSON.stringify({ event: { id: "evt_1" } });
		const timestamp = 1_777_728_000;
		const signature = signInboundWebhookPayload(secret, rawBody, timestamp);

		expect(signature).toMatch(/^t=1777728000,v1=[a-f0-9]{64}$/);
		expect(
			verifyInboundWebhookSignature(secret, rawBody, signature, {
				now: timestamp * 1000,
			}),
		).toEqual({ valid: true });
		expect(
			verifyInboundWebhookSignature(secret, `${rawBody}x`, signature, {
				now: timestamp * 1000,
			}),
		).toEqual({ valid: false, reason: "invalid_signature" });
		expect(
			verifyInboundWebhookSignature("wrong", rawBody, signature, {
				now: timestamp * 1000,
			}),
		).toEqual({ valid: false, reason: "invalid_signature" });
	});

	it("rejects missing timestamps", () => {
		const secret = "whsec_test_secret";
		const rawBody = JSON.stringify({ event: { id: "evt_1" } });
		const legacySignature = `sha256=${"a".repeat(64)}`;

		expect(
			verifyInboundWebhookSignature(secret, rawBody, legacySignature, {
				now: 1_777_728_000_000,
			}),
		).toEqual({ valid: false, reason: "missing_timestamp" });
	});

	it("rejects expired timestamps outside the replay window", () => {
		const secret = "whsec_test_secret";
		const rawBody = JSON.stringify({ event: { id: "evt_1" } });
		const timestamp = 1_777_728_000;
		const signature = signInboundWebhookPayload(secret, rawBody, timestamp);

		expect(
			verifyInboundWebhookSignature(secret, rawBody, signature, {
				now:
					(timestamp + INBOUND_WEBHOOK_SIGNATURE_TOLERANCE_SECONDS + 1) * 1000,
			}),
		).toEqual({ valid: false, reason: "expired_timestamp" });
	});

	it("accepts duplicate v1 values and multiple signature headers in compatible formats", () => {
		const secret = "whsec_test_secret";
		const rawBody = JSON.stringify({ event: { id: "evt_1" } });
		const timestamp = 1_777_728_000;
		const badDigest = "0".repeat(64);
		const goodSignature = signInboundWebhookPayload(secret, rawBody, timestamp);
		const goodDigest = goodSignature.split("v1=")[1];

		expect(
			verifyInboundWebhookSignature(
				secret,
				rawBody,
				`t=${timestamp},v1=${badDigest},v1=${goodDigest}`,
				{ now: timestamp * 1000 },
			),
		).toEqual({ valid: true });
		expect(
			verifyInboundWebhookSignature(
				secret,
				rawBody,
				`t=${timestamp}, v1=${badDigest}, ${goodSignature}`,
				{ now: timestamp * 1000 },
			),
		).toEqual({ valid: true });
	});

	it("defaults signature verification time to Date.now", () => {
		const secret = "whsec_test_secret";
		const rawBody = JSON.stringify({ event: { id: "evt_1" } });
		const timestamp = 1_777_728_000;
		const signature = signInboundWebhookPayload(secret, rawBody, timestamp);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(timestamp * 1000);

		try {
			expect(verifyInboundWebhookSignature(secret, rawBody, signature)).toEqual(
				{
					valid: true,
				},
			);
		} finally {
			nowSpy.mockRestore();
		}
	});

	it("compares stored secret hashes without exposing raw secret", () => {
		const secret = "whsec_test_secret";
		const hash =
			"7a200eb89adb0904fd5bc5ac4cac4f9528b0ac7bf03cbc2aa1508c26b055776f";

		expect(verifyInboundWebhookSecretHash(secret, hash)).toBe(true);
		expect(verifyInboundWebhookSecretHash("wrong", hash)).toBe(false);
	});

	it("maps payload fields by dot path including array indexes", () => {
		const payload = {
			customer: { phone: "+155****4567" },
			event: {
				id: "evt_123",
				template_name: "order_confirmation",
				parameters: [{ text: "A-100" }],
			},
		};

		expect(
			mapInboundWebhookPayload(payload, {
				to: "customer.phone",
				templateName: "event.template_name",
				firstParameter: "event.parameters.0.text",
				missing: "event.nope",
			}),
		).toEqual({
			to: "+155****4567",
			templateName: "order_confirmation",
			firstParameter: "A-100",
		});
	});

	it("rejects unsafe mapping targets before object mutation", () => {
		expect(() =>
			mapInboundWebhookPayload(
				{ customer: { phone: "+155****4567" } },
				{ "__proto__.polluted": "literal:yes" },
			),
		).toThrow("unsafe_mapping_target");
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
	});

	it("maps builder expressions into nested transactional parameters", () => {
		const payload = {
			customer: { phone: "+155****4567" },
			receipt: {
				id: "R-1001",
				pdf: "https://example.com/R-1001.pdf",
			},
		};

		expect(
			mapInboundWebhookPayload(payload, {
				to: "path:customer.phone",
				templateName: "literal:payment_receipt_document",
				"parameters.body.1": "path:receipt.id",
				"parameters.header.document.link": "path:receipt.pdf",
				"parameters.header.document.filename": "literal:receipt.pdf",
				"parameters.buttons.url.0.index": "json:0",
			}),
		).toEqual({
			to: "+155****4567",
			templateName: "payment_receipt_document",
			parameters: {
				body: { "1": "R-1001" },
				header: {
					document: {
						link: "https://example.com/R-1001.pdf",
						filename: "receipt.pdf",
					},
				},
				buttons: { url: [{ index: 0 }] },
			},
		});
	});

	it("maps config rows without raw secret material", () => {
		const mapped = mapInboundWebhookConfigRow({
			id: "cfg_1",
			workspace_id: "ws_1",
			name: "Orders",
			slug: "orders-abc123",
			secret_hash: "hash_should_not_escape",
			secret_prefix: "whsec_test",
			is_enabled: false,
			action_type: "transactional_template_send",
			channel_id: null,
			template_name: "order_confirmation",
			template_locale: "en_US",
			mapping: { to: "customer.phone" },
			allowed_template_names: ["order_confirmation"],
			dry_run: true,
			created_by: "user_1",
			created_at: "2026-05-02T00:00:00.000Z",
			updated_at: "2026-05-02T00:00:00.000Z",
			last_triggered_at: null,
			workflow_id: "workflow_1",
		});

		expect(mapped.secretPrefix).toBe("whsec_test");
		expect("secret_hash" in mapped).toBe(false);
		expect("secretHash" in mapped).toBe(false);
		expect(mapped.workspaceId).toBe("ws_1");
		expect(mapped.dryRun).toBe(true);
		expect(mapped.workflowId).toBe("workflow_1");
	});

	it("dispatches linked configs into dry-run workflow runs without sending", async () => {
		const rawBody = JSON.stringify({
			event: { id: "evt-1" },
			customer: { phone: "+15551234567" },
			reservation: { code: "OPT-100" },
		});
		const db = createFakeDb({
			inbound_webhook_configs: [createConfigRow({ workflow_id: "workflow-1" })],
			workflow_definitions: [createWorkflowRow()],
		});
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_777_728_000_000);

		try {
			const result = await processInboundWebhookInSupabase(
				createFakeAdmin(db) as never,
				{
					slug: "option-expiry",
					rawBody,
					headers: signedHeaders(rawBody),
					idempotencyKey: "evt-1",
				},
			);

			expect(result?.status).toBe("dry_run");
			expect(result?.run.mappedRequest).toMatchObject({
				actionType: "workflow_dry_run",
				workflowId: "workflow-1",
				dryRun: true,
			});
			expect(result?.workflowRun).toMatchObject({
				id: "workflow-run-1",
				status: "dry_run",
				stepCount: 1,
			});
			expect(db.workflow_runs).toHaveLength(1);
			expect(db.workflow_runs[0]).toMatchObject({
				id: "workflow-run-1",
				workspace_id: "ws-1",
				workflow_id: "workflow-1",
				trigger_type: "webhook",
				trigger_ref_id: "cfg-1",
				status: "dry_run",
			});
			expect(db.workflow_run_steps).toEqual([
				expect.objectContaining({
					run_id: "workflow-run-1",
					step_key: "action_1",
					step_type: "send_template",
					status: "completed",
					output_summary: expect.objectContaining({
						dryRun: true,
						templateName: "option_expiry",
					}),
				}),
			]);
			expect(db.inbound_webhook_configs[0]?.last_triggered_at).toBeTruthy();
		} finally {
			nowSpy.mockRestore();
		}
	});

	it("does not invoke workflow runs when signature verification fails", async () => {
		const rawBody = JSON.stringify({ event: { id: "evt-1" } });
		const db = createFakeDb({
			inbound_webhook_configs: [createConfigRow({ workflow_id: "workflow-1" })],
			workflow_definitions: [createWorkflowRow()],
		});

		const result = await processInboundWebhookInSupabase(
			createFakeAdmin(db) as never,
			{
				slug: "option-expiry",
				rawBody,
				headers: new Headers({ "x-switchbord-signature": "t=1,v1=bad" }),
				idempotencyKey: "evt-1",
			},
		);

		expect(result?.status).toBe("failed");
		expect(result?.run.signatureValid).toBe(false);
		expect(db.workflow_runs).toEqual([]);
		expect(db.workflow_run_steps).toEqual([]);
	});

	it("skips workflow dry-runs for duplicate idempotency keys", async () => {
		const rawBody = JSON.stringify({
			event: { id: "evt-1" },
			customer: { phone: "+15551234567" },
		});
		const db = createFakeDb({
			inbound_webhook_configs: [createConfigRow({ workflow_id: "workflow-1" })],
			workflow_definitions: [createWorkflowRow()],
		});
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_777_728_000_000);

		try {
			await processInboundWebhookInSupabase(createFakeAdmin(db) as never, {
				slug: "option-expiry",
				rawBody,
				headers: signedHeaders(rawBody, "evt-1"),
				idempotencyKey: "evt-1",
			});
			const duplicate = await processInboundWebhookInSupabase(
				createFakeAdmin(db) as never,
				{
					slug: "option-expiry",
					rawBody,
					headers: signedHeaders(rawBody, "evt-1"),
					idempotencyKey: "evt-1",
				},
			);

			expect(duplicate?.status).toBe("skipped_duplicate");
			expect(db.workflow_runs).toHaveLength(1);
			expect(db.workflow_run_steps).toHaveLength(1);
		} finally {
			nowSpy.mockRestore();
		}
	});

	it("keeps the legacy dry-run path for unlinked configs", async () => {
		const rawBody = JSON.stringify({
			event: { id: "evt-1" },
			customer: { phone: "+15551234567" },
			reservation: { code: "OPT-100" },
		});
		const db = createFakeDb({
			inbound_webhook_configs: [createConfigRow()],
			workflow_definitions: [createWorkflowRow()],
		});
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_777_728_000_000);

		try {
			const result = await processInboundWebhookInSupabase(
				createFakeAdmin(db) as never,
				{
					slug: "option-expiry",
					rawBody,
					headers: signedHeaders(rawBody),
					idempotencyKey: "evt-1",
				},
			);

			expect(result?.status).toBe("dry_run");
			expect(result?.run.mappedRequest).toMatchObject({
				actionType: "transactional_template_send",
				templateName: "option_expiry",
				dryRun: true,
			});
			expect(db.workflow_runs).toEqual([]);
			expect(db.workflow_run_steps).toEqual([]);
		} finally {
			nowSpy.mockRestore();
		}
	});
});
