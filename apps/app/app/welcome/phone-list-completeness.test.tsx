import { createHmac, randomBytes } from "node:crypto";
import { resolveProviderApiVersion } from "@repo/whatsapp";
import { PHONE_NUMBER_STATUS_FIELDS } from "@repo/whatsapp/phone-numbers";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import { GET } from "../api/welcome/phones/route";
import { signedGraphRead } from "../api/welcome/phones/signed-graph-read";
import { WelcomeWizard } from "./welcome-wizard";

vi.mock("@repo/auth/client", () => ({ createBrowserSupabaseClient: vi.fn() }));
vi.mock("@repo/realtime", () => ({
	MESSAGE_STATUS_UPDATED: "message.status_updated",
	subscribeToWorkspaceGeneric: vi.fn(),
}));
vi.mock("@/lib/settings-auth", () => ({
	requireChannelConfigAccess: async () => ({
		workspaceId: "fixture-workspace",
	}),
}));
vi.mock("@repo/database", () => ({
	createAdminClient: vi.fn(),
	resolvePhoneDiscoveryCredentials: async () => ({ accessToken, appSecret }),
	updateChannelSettings: vi.fn(),
}));
vi.mock("@repo/observability/error", () => ({ captureException: vi.fn() }));
vi.mock(
	import("../api/welcome/phones/signed-graph-read"),
	async (importOriginal) => ({
		...(await importOriginal()),
		signedGraphRead: vi.fn(),
	}),
);
vi.mock("@/lib/meta-phone-registration", () => ({
	autoRegisterChannel: vi.fn(),
}));

const accessToken = randomBytes(16).toString("hex");
const appSecret = randomBytes(16).toString("hex");
const proof = createHmac("sha256", appSecret).update(accessToken).digest("hex");
const wabaId = "101";
const row = { id: "202", display_phone_number: "+1 202 555 0147" };
const cursor = "page+&2";
const page = (extra = {}, status = 200) => ({
	body: { data: [row], ...extra },
	status,
});
const more = page({
	paging: { next: "https://unused.invalid/edge", cursors: { after: cursor } },
});
const terminal = page({
	complete: true,
	partial: false,
	paging: { cursors: { after: "last" } },
});
const incomplete = [
	["206 on page one", [page({}, 206)]],
	["206 after a matching row", [more, page({}, 206)]],
	["other non-200 success", [page({}, 202)]],
	["partial on page one", [page({ partial: true })]],
	["partial after a matching row", [more, page({ partial: true })]],
	["incomplete", [page({ incomplete: true })]],
	["truncated", [page({ truncated: true })]],
	["complete: false", [page({ complete: false })]],
	["malformed completeness flag", [page({ partial: "false" })]],
	["malformed error envelope", [page({ error: null })]],
	["malformed row after a matching row", [page({ data: [row, null] })]],
	["overlong phone ID", [page({ data: [{ ...row, id: "1".repeat(33) }] })]],
	["malformed terminal cursor with a row", [page({ paging: { cursors: 7 } })]],
	[
		"malformed empty terminal page after a matching row",
		[more, page({ data: [], paging: null })],
	],
	[
		"unusable next marker",
		[page({ paging: { next: " ", cursors: { after: cursor } } })],
	],
] as const;

type View = "picker" | "identity";
const w = en.welcome;

// Keep the GET handler in the loop: a local 200 can hide a partial Graph response.
async function load(
	view: View,
	pages: readonly ReturnType<typeof page>[],
	statusHttp = 200,
) {
	const localUrl = `/api/welcome/phones?wabaId=${wabaId}${view === "identity" ? "&view=identity" : ""}`;
	const base = `https://graph.facebook.com/${resolveProviderApiVersion()}`;
	const listUrl = `${base}/${wabaId}/phone_numbers`;
	const reads: string[] = [];
	let listReads = 0;
	const local: number[] = [];
	let body: unknown;
	vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
		if ((init.method ?? "GET") !== "GET") {
			reads.push("unexpected write");
			throw new Error("read-only fixture");
		}
		if (input !== localUrl) {
			reads.push("unexpected fetch");
			throw new Error("expected only the local discovery route");
		}
		const response = await GET(
			new Request(`http://fixture.invalid${input}`, init),
		);
		local.push(response.status);
		body = await response.clone().json();
		return response;
	});
	vi.mocked(signedGraphRead).mockImplementation(
		async (url, authorization, signal) => {
			const endpoint = url.origin + url.pathname;
			const params = url.searchParams;
			const list = endpoint === listUrl;
			const continuation = list && listReads > 0;
			const fields = list
				? view === "identity"
					? "id,display_phone_number"
					: "id,display_phone_number,verified_name,quality_rating"
				: PHONE_NUMBER_STATUS_FIELDS.join(",");
			if (
				url.username ||
				url.password ||
				url.hash ||
				signal.aborted ||
				params.size !== (continuation ? 3 : 2) ||
				params.get("fields") !== fields ||
				params.get("after") !== (continuation ? cursor : null) ||
				params.get("appsecret_proof") !== proof ||
				authorization !== `Bearer ${accessToken}`
			)
				reads.push("invalid signed read");
			if (list) {
				const p = pages[listReads++];
				reads.push("list");
				if (p) return Response.json(p.body, { status: p.status });
			} else if (endpoint === `${base}/${row.id}`) {
				reads.push("status");
				return Response.json(
					statusHttp === 200
						? { id: row.id, status: "CONNECTED" }
						: { error: { code: 10 } },
					{ status: statusHttp },
				);
			}
			reads.push("unexpected read");
			throw new Error("unexpected fixture read");
		},
	);
	window.localStorage.setItem(
		"sb-welcome-state-v1",
		JSON.stringify({ step: 2, wabaIdInput: wabaId }),
	);
	render(
		<NextIntlClientProvider locale="en" messages={en}>
			<WelcomeWizard
				demoMode={false}
				workspaceId="fixture-workspace"
				webhookUrl="/unused"
			/>
		</NextIntlClientProvider>,
	);
	const t = w.knownPhone;
	if (view === "identity") {
		fireEvent.click(screen.getByRole("button", { name: t.title }));
		for (const [label, value] of [
			[t.wabaId, wabaId],
			[t.phoneId, row.id],
			[t.expectedNumber, row.display_phone_number],
		]) {
			fireEvent.change(screen.getByLabelText(label), { target: { value } });
		}
	}
	const action = view === "picker" ? w.actions.loadPhones : t.verify;
	fireEvent.click(screen.getByRole("button", { name: action }));
	// Wait for completion, not for an error: a regression can finish with a row.
	await waitFor(() => {
		expect(local).toHaveLength(1);
		expect(
			screen.getByRole<HTMLButtonElement>("button", { name: action }).disabled,
		).toBe(false);
	});
	expect(listReads).toBe(pages.length);
	return { reads, http: local[0], body };
}

const queryUseNumber = () =>
	screen.queryByRole<HTMLButtonElement>("button", {
		name: w.actions.useThisNumber,
	});
afterEach(() => {
	cleanup();
	vi.mocked(signedGraphRead).mockReset();
	vi.unstubAllGlobals();
	window.localStorage.clear();
});

describe.each([
	"picker",
	"identity",
] as const)("signed discovery in the mounted %s", (view) => {
	it.each(
		incomplete,
	)("rejects %s without an actionable phone or a status lookup", async (_, pages) => {
		const result = await load(view, pages);
		expect(queryUseNumber()?.disabled ?? true).toBe(true);
		expect(screen.queryByRole("radio")).toBeNull();
		expect(
			screen.getByRole(view === "picker" ? "alert" : "status").textContent,
		).toContain(
			view === "picker"
				? w.errors.phoneListIncomplete
				: w.knownPhone.incomplete,
		);
		expect(result).toEqual({
			reads: pages.map(() => "list"),
			http: 502,
			body: {
				error: "meta_phone_list_incomplete",
				diagnostics: { httpStatus: pages[pages.length - 1].status },
			},
		});
	});

	it.each([
		200, 403,
	])("keeps a complete list with a terminal cursor (optional status HTTP %i)", async (statusHttp) => {
		const result = await load(view, [terminal], statusHttp);
		expect(result.http).toBe(200);
		if (view === "picker") {
			expect(result.reads).toEqual(["list", "status"]);
			expect(result.body).toMatchObject({
				phones: [
					{
						id: row.id,
						displayPhoneNumber: row.display_phone_number,
						status: statusHttp === 200 ? "CONNECTED" : null,
					},
				],
			});
			expect(screen.getByRole<HTMLInputElement>("radio").checked).toBe(true);
			expect(queryUseNumber()?.disabled).toBe(false);
		} else {
			expect(result.reads).toEqual(["list"]);
			expect(screen.getByRole("status").textContent).toBe(w.knownPhone.match);
		}
	});
});
