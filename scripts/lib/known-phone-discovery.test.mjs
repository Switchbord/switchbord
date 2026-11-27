import assert from "node:assert/strict";
import test from "node:test";
import { checkKnownPhone } from "./known-phone-discovery.mjs";

const target = {
	wabaId: "101",
	phoneId: "202",
	expectedNumber: "+1 202-555-0147",
};
const fields = "id,display_phone_number";
const row = { id: target.phoneId, display_phone_number: "1 (202) 555-0147" };
const other = { id: "303", display_phone_number: "+1 202-555-0199" };
const edge = (after) => [
	`${target.wabaId}/phone_numbers`,
	after === undefined ? { fields } : { fields, after },
];
const node = [target.phoneId, { fields }];
const ok = (body) => ({ status: 200, body });
const page = (data, paging) =>
	ok(paging === undefined ? { data } : { data, paging });
const continuation = (after) => ({
	next: "https://unused.invalid/other?private=omitted",
	cursors: { after },
});

// Record before delivering the fixture. Check the entire transcript outside
// the fake: a production catch must not be able to swallow an assertion.
async function verify(replies, calls, expected, input = target) {
	const seen = [];
	const actual = await checkKnownPhone(input, async (...args) => {
		seen.push(structuredClone(args));
		const reply = replies[seen.length - 1];
		if (reply instanceof Error) throw reply;
		return reply;
	});
	assert.deepEqual(seen, calls);
	assert.deepEqual(actual, expected);
}

test("only a complete WABA edge can prove the specified phone and display", async () => {
	await verify([page([row])], [edge()], { status: "match" });
});

test("rejects malformed or missing target values before the first read", async () => {
	for (const input of [
		null,
		{},
		{ ...target, wabaId: "101/phones" },
		{ ...target, phoneId: 202 },
		{ ...target, phoneId: "202?fields=x" },
		{ ...target, phoneId: "1".repeat(33) },
		{ ...target, expectedNumber: "2025550147" },
	]) {
		await verify([], [], { status: "invalid_input" }, input);
	}
});

test("rebuilds the edge with an opaque cursor and ignores a terminal after", async () => {
	const after = "cursor&fields=extra?#%25";
	await verify(
		[
			page([other], continuation(after)),
			page([row], { cursors: { after: "last" } }),
		],
		[edge(), edge(after)],
		{ status: "match" },
	);
});

test("matches the ID and full display, not a different ID with the same digits", async () => {
	await verify([page([])], [edge()], { status: "not_listed" });
	await verify([page([{ ...row, id: other.id }])], [edge()], {
		status: "not_listed",
	});
	await verify(
		[page([{ ...row, display_phone_number: other.display_phone_number }])],
		[edge()],
		{ status: "number_mismatch" },
	);
});

test("preserves duplicates for the shared matcher's conflict check across pages", async () => {
	for (const [display, status] of [
		[target.expectedNumber, "match"],
		[other.display_phone_number, "incomplete"],
		["unknown", "incomplete"],
	]) {
		await verify(
			[
				page([row], continuation("A")),
				page([{ ...row, display_phone_number: display }]),
			],
			[edge(), edge("A")],
			{ status },
		);
	}
});

test("malformed success cannot establish presence or absence", async () => {
	for (const body of [
		null,
		[],
		"not-json",
		{},
		{ data: {} },
		{ data: [null] },
		{ data: [{ id: target.phoneId }] },
	]) {
		await verify([ok(body)], [edge()], { status: "incomplete" });
	}
	for (const id of [undefined, "", 303, "3.03", "303/", "３", "3".repeat(33)]) {
		await verify([page([row, { id }], continuation("A"))], [edge()], {
			status: "incomplete",
		});
	}
});

test("refuses malformed paging or unusable continuation without another GET", async () => {
	for (const paging of [
		null,
		true,
		[],
		"unexpected",
		{ next: false },
		{ next: " " },
		{ next: 42 },
		{ next: "more" },
		{ next: "more", cursors: [] },
		{ cursors: false },
		...[null, 1, "", "has space", "A\n", "ø", "A".repeat(2049)].map(
			continuation,
		),
	]) {
		await verify([page([row], paging)], [edge()], { status: "incomplete" });
	}
});

test("a repeated non-adjacent cursor cannot restart paging", async () => {
	await verify(
		[
			page([row], continuation("A")),
			page([], continuation("B")),
			page([], continuation("A")),
		],
		[edge(), edge("A"), edge("B")],
		{ status: "incomplete" },
	);
});

test("accepts the last permitted page but will not ask for a seventeenth", async () => {
	const reads = Array.from({ length: 16 }, (_, i) =>
		page(i === 0 ? [row] : [], continuation(`page-${i + 1}`)),
	);
	const calls = Array.from({ length: 16 }, (_, i) =>
		edge(i ? `page-${i}` : undefined),
	);
	await verify(reads, calls, { status: "incomplete" });
	await verify([...reads.slice(0, -1), page([])], calls, { status: "match" });
});

test("counts every row across pages, even duplicates", async () => {
	const first = page(Array(999).fill(row), continuation("A"));
	await verify([first, page([row])], [edge(), edge("A")], { status: "match" });
	await verify(
		[first, page([row, row], continuation("B"))],
		[edge(), edge("A")],
		{ status: "incomplete" },
	);
});

test("snapshots the validated target before an asynchronous read", async () => {
	const input = { ...target };
	const result = await checkKnownPhone(input, async () => {
		input.phoneId = other.id;
		input.expectedNumber = other.display_phone_number;
		return page([row]);
	});
	assert.deepEqual(result, { status: "match" });
});

const diagnostic = (status, httpStatus, metaCode, metaSubcode) => {
	const diagnostics = { httpStatus };
	if (metaCode !== undefined) diagnostics.metaCode = metaCode;
	if (metaSubcode !== undefined) diagnostics.metaSubcode = metaSubcode;
	return { status, diagnostics };
};
const failure = (status, code, extra) => ({
	status,
	body: {
		error: {
			code,
			error_subcode: 33,
			message: "private fixture",
			fbtrace_id: "private trace",
			...extra,
		},
	},
});

test("classifies token and transient failures without a retry or phone probe", async () => {
	for (const [httpStatus, code, extra, status] of [
		[400, 190, {}, "token_rejected"],
		[403, 102, {}, "token_rejected"],
		[401, 100, {}, "token_rejected"],
		[429, 100, {}, "retry"],
		[503, 100, {}, "retry"],
		[408, 100, {}, "retry"],
		[403, 10, { is_transient: true }, "retry"],
		...[1, 2, 4, 17, 32, 613, 80007].map((code) => [400, code, {}, "retry"]),
		[400, 300, {}, "request_failed"],
		[302, 100, {}, "request_failed"],
		[200, 190, {}, "token_rejected"],
	]) {
		await verify(
			[failure(httpStatus, code, extra)],
			[edge()],
			diagnostic(status, httpStatus, code, 33),
		);
	}
});

test("returns bounded numeric diagnostics, never raw response fields or error text", async () => {
	for (const [code, subcode] of [
		["100", 1e12],
		[0, -1],
		[10_000_000, 2.5],
		[[], {}],
	]) {
		await verify(
			[
				failure(400, code, {
					error_subcode: subcode,
					error_data: { details: "private" },
				}),
			],
			[edge()],
			diagnostic("request_failed", 400),
		);
	}
	await verify(
		[failure(400, 9_999_999, { error_subcode: 1 })],
		[edge()],
		diagnostic("request_failed", 400, 9_999_999, 1),
	);
	await verify(
		[ok({ data: [row], error: "private error" })],
		[edge()],
		diagnostic("request_failed", 200),
	);
});

test("refusal, timeout, malformed status and partial HTTP responses never prove membership", async () => {
	await verify([new Error("private transport refusal")], [edge()], {
		status: "request_failed",
	});
	for (const name of ["AbortError", "TimeoutError"]) {
		await verify([new DOMException("private timeout detail", name)], [edge()], {
			status: "retry",
		});
	}
	for (const reply of [
		undefined,
		{},
		{ status: "200", body: { data: [row] } },
		{ status: 600 },
		{ status: 20.5 },
	]) {
		await verify([reply], [edge()], { status: "request_failed" });
	}
	await verify(
		[{ status: 206, body: { data: [row] } }],
		[edge()],
		diagnostic("incomplete", 206),
	);
});

test("only an ambiguous first page permits one exact phone read; it cannot prove a WABA match", async () => {
	for (const [httpStatus, code, status] of [
		[400, 100, "waba_unavailable"],
		[404, undefined, "waba_unavailable"],
		[403, undefined, "access_denied"],
		[400, 10, "access_denied"],
		[400, 200, "access_denied"],
		[400, 299, "access_denied"],
	]) {
		await verify([failure(httpStatus, code), ok(row)], [edge(), node], {
			...diagnostic(status, httpStatus, code, 33),
			phoneProbe: "readable_phone_only",
		});
	}
});

test("explicit proof errors stop the first read; code 100 alone is ambiguous", async () => {
	for (const [message, status] of [
		[
			"(#100) API calls from the server require an appsecret_proof argument",
			"appsecret_proof_required",
		],
		[
			"Invalid appsecret_proof provided in the API argument",
			"appsecret_proof_invalid",
		],
	]) {
		const reply = failure(400, 100, { message });
		await verify([reply], [edge()], diagnostic(status, 400, 100, 33));
		await verify([page([row], continuation("A")), reply], [edge(), edge("A")], {
			...diagnostic("incomplete", 400, 100, 33),
			reason: status,
		});
	}
	await verify(
		[failure(400, 100, { message: "Unknown field: appsecret_proof" }), ok(row)],
		[edge(), node],
		{
			...diagnostic("waba_unavailable", 400, 100, 33),
			phoneProbe: "readable_phone_only",
		},
	);
});

test("a probe mismatch, unreadable node, or wrong node is not membership evidence", async () => {
	for (const [reply, phoneProbe] of [
		[
			failure(400, 100, {
				message: "Invalid appsecret_proof provided in the API argument",
			}),
			"appsecret_proof_invalid",
		],
		[
			ok({ ...row, display_phone_number: other.display_phone_number }),
			"number_mismatch",
		],
		[ok({ ...row, id: other.id }), "unavailable"],
		[ok({ id: row.id }), "unavailable"],
		[ok(null), "unavailable"],
		[ok([row]), "unavailable"],
		[ok({ ...row, error: { code: 100 } }), "unavailable"],
		[failure(404, 100), "unavailable"],
		[new Error("private"), "unavailable"],
	]) {
		await verify([failure(400, 100), reply], [edge(), node], {
			...diagnostic("waba_unavailable", 400, 100, 33),
			phoneProbe,
		});
	}
});

test("a message merely discussing proof is not an explicit proof failure", async () => {
	const reply = failure(400, 100, {
		message: "This endpoint does not require an appsecret_proof argument.",
	});
	await verify([reply, ok(row)], [edge(), node], {
		...diagnostic("waba_unavailable", 400, 100, 33),
		phoneProbe: "readable_phone_only",
	});
});

test("later errors always discard partial evidence, with no phone probe", async () => {
	for (const [reply, expected] of [
		[failure(403, 200), diagnostic("incomplete", 403, 200, 33)],
		[failure(404, 100), diagnostic("incomplete", 404, 100, 33)],
		[failure(400, 190), diagnostic("incomplete", 400, 190, 33)],
		[failure(503, 100), diagnostic("incomplete", 503, 100, 33)],
		[new DOMException("private", "TimeoutError"), { status: "incomplete" }],
		[new Error("private refusal"), { status: "incomplete" }],
		[ok(null), { status: "incomplete" }],
	]) {
		await verify(
			[page([row], continuation("A")), reply],
			[edge(), edge("A")],
			expected,
		);
	}
});
