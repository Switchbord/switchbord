import { spawnSync } from "node:child_process";
import path from "node:path";
import { resolveProviderApiVersion } from "@repo/whatsapp";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import { GET } from "../api/welcome/phones/route";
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
	resolvePhoneDiscoveryCredentials: async () => ({
		accessToken: "fixture-token",
	}),
	updateChannelSettings: vi.fn(),
}));
vi.mock("@repo/observability/error", () => ({ captureException: vi.fn() }));
vi.mock("@/lib/meta-phone-registration", () => ({
	autoRegisterChannel: vi.fn(),
}));

const target = {
	wabaId: "101",
	phoneId: "202",
	expectedNumber: "+1 202 555 0147",
};
const row = { id: target.phoneId, display_phone_number: target.expectedNumber };
const other = { id: "303", display_phone_number: "+1 202 555 0111" };
const mismatch = { ...row, display_phone_number: other.display_phone_number };
const cursor = "A+&fields=ignored#fragment";
const more = {
	paging: {
		next: "https://unused.invalid/other-edge",
		cursors: { after: cursor },
	},
};
const privateText = "private-synthetic-provider-body";
const page = (rows: (typeof row)[], extra = {}, status = 200) => ({
	text: JSON.stringify({ data: rows, ...extra }),
	status,
});
const error = (code: number, status: number) => ({
	text: JSON.stringify({ error: { code, message: privateText } }),
	status,
});

// The same bytes/status on each Graph read, not a mocked browser response or
// an exception injected after the CLI transport. Only complete evidence may
// produce any of the three definitive membership outcomes.
const cases = [
	["complete match", [page([other, row])], "match"],
	["complete absence", [page([other])], "not_listed"],
	["complete mismatch", [page([mismatch])], "number_mismatch"],
	["206 match", [page([row], {}, 206)], "incomplete"],
	["206 absent", [page([], {}, 206)], "incomplete"],
	["206 mismatch", [page([mismatch], {}, 206)], "incomplete"],
	["later 206", [page([row], more), page([], {}, 206)], "incomplete"],
	["202 with data", [page([row], {}, 202)], "incomplete"],
	["206 non-JSON", [{ text: privateText, status: 206 }], "incomplete"],
	["202 non-JSON", [{ text: privateText, status: 202 }], "incomplete"],
	["complete:false match", [page([row], { complete: false })], "incomplete"],
	["complete:false absence", [page([], { complete: false })], "incomplete"],
	[
		"complete:false mismatch",
		[page([mismatch], { complete: false })],
		"incomplete",
	],
	[
		"later partial page",
		[page([row], more), page([], { partial: true })],
		"incomplete",
	],
	[
		"explicit partial overrides rows plus an asset error",
		[
			page([row], {
				complete: false,
				error: { code: 100, message: privateText },
			}),
		],
		"incomplete",
	],
	["truncated page", [page([], { truncated: true })], "incomplete"],
	["incomplete page", [page([row], { incomplete: true })], "incomplete"],
	[
		"explicit complete page",
		[page([row], { complete: true, partial: false })],
		"match",
	],
	[
		"valid terminal cursor",
		[page([row], { paging: { cursors: { after: "last" } } })],
		"match",
	],
	["null paging", [page([row], { paging: null })], "incomplete"],
	[
		"malformed terminal cursors",
		[page([row], { paging: { cursors: 7 } })],
		"incomplete",
	],
	[
		"malformed terminal after",
		[page([], { paging: { cursors: { after: [] } } })],
		"incomplete",
	],
	[
		"blank next",
		[page([], { paging: { next: " ", cursors: { after: cursor } } })],
		"incomplete",
	],
	[
		"null error with rows",
		[page([row], { error: null })],
		"incomplete",
		"request_failed",
	],
	[
		"equivalent digits",
		[
			page([row], more),
			page([{ ...row, display_phone_number: "12025550147" }]),
		],
		"match",
	],
	["target conflict", [page([row], more), page([mismatch])], "incomplete"],
	[
		"unrelated conflict",
		[
			page([row, other], more),
			page([{ ...other, display_phone_number: "+1 202 555 0112" }]),
		],
		"match",
	],
	[
		"overlong padded display",
		[
			page([
				{
					...row,
					display_phone_number: " ".repeat(80) + target.expectedNumber,
				},
			]),
		],
		"incomplete",
	],
	["408 before asset diagnosis", [error(100, 408)], "incomplete", "retry"],
	["later access failure", [page([row], more), error(10, 403)], "incomplete"],
] as const;

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	window.localStorage.clear();
});

it.each(cases)(
	"Graph → wizard and CLI: %s",
	async (_, pages, ui, cli?: string) => {
		const version = resolveProviderApiVersion();
		const expectedUrls = pages.map((_, i) => {
			const url = new URL(
				`https://graph.facebook.com/${version}/${target.wabaId}/phone_numbers`,
			);
			url.searchParams.set("fields", "id,display_phone_number");
			if (i) url.searchParams.set("after", cursor);
			return url.href;
		});
		const scripts = path.resolve(import.meta.dirname, "../../../../scripts");
		const child = spawnSync(
			process.execPath,
			[
				"--import",
				path.join(scripts, "test-fixtures/known-phone-cli-preload.mjs"),
				path.join(scripts, "whatsapp-check.mjs"),
				"--waba",
				target.wabaId,
				"--phone-id",
				target.phoneId,
				"--number",
				target.expectedNumber,
			],
			{
				input: JSON.stringify(pages),
				encoding: "utf8",
				timeout: 3_000,
				killSignal: "SIGKILL",
				env: { NODE_ENV: "test", WHATSAPP_META_API_VERSION: version },
				stdio: ["pipe", "pipe", "pipe", "pipe"],
			},
		);
		expect(child.error).toBeUndefined();
		const result = JSON.parse(child.stdout);
		const cliUrls = String(child.output[3]).trimEnd().split("\n");

		const graphUrls: string[] = [];
		const browserRequests: {
			url: string;
			method?: string;
			body?: BodyInit | null;
		}[] = [];
		let routeText: string | undefined;
		vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
			if (url.startsWith("/api/")) {
				browserRequests.push({ url, method: init.method, body: init.body });
				const response = await GET(
					new Request(`http://fixture.invalid${url}`, init),
				);
				routeText = await response.clone().text();
				return response;
			}
			graphUrls.push(url);
			const p = pages[graphUrls.length - 1];
			return new Response(p.text, { status: p.status });
		});
		const t = en.welcome.knownPhone;
		render(
			<NextIntlClientProvider locale="en" messages={en}>
				<WelcomeWizard
					demoMode={false}
					workspaceId="fixture-workspace"
					webhookUrl="/unused"
				/>
			</NextIntlClientProvider>,
		);
		fireEvent.click(screen.getByRole("button", { name: t.title }));
		for (const key of ["wabaId", "phoneId", "expectedNumber"] as const)
			fireEvent.change(screen.getByLabelText(t[key]), {
				target: { value: target[key] },
			});
		fireEvent.click(screen.getByRole("button", { name: t.verify }));
		const output = screen.getByRole("status");
		await waitFor(
			() => {
				expect(output.textContent).toBeTruthy();
				expect(output.textContent).not.toBe(t.checking);
			},
			{ timeout: 2_000 },
		);
		expect([output.textContent, result.status]).toEqual([t[ui], cli ?? ui]);
		expect(browserRequests).toEqual([
			{
				url: `/api/welcome/phones?wabaId=${target.wabaId}&view=identity`,
				method: "GET",
				body: undefined,
			},
		]);
		expect(graphUrls).toEqual(expectedUrls);
		expect(cliUrls).toEqual(expectedUrls);
		expect(child.status).toBe(cli === undefined && ui === "match" ? 0 : 1);
		expect(routeText).toBeDefined();
		const last = pages[pages.length - 1];
		if (last.status !== 200) {
			expect(result.diagnostics?.httpStatus).toBe(last.status);
			expect(JSON.parse(routeText ?? "null")).toMatchObject({
				error:
					last.status === 408
						? "meta_phone_retry"
						: "meta_phone_list_incomplete",
				diagnostics: { httpStatus: last.status },
			});
		}
		for (const text of [
			routeText,
			child.stdout,
			child.stderr,
			document.body.textContent,
		]) {
			expect(text).not.toContain(privateText);
			expect(text).not.toContain("fixture-token");
		}
	},
	5_000,
);
