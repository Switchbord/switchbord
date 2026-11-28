import { afterEach, describe, expect, it, vi } from "vitest";

// getRuntimeIdentity is the no-database half of getRuntimeStatus: any client
// use here would bring back the per-page count queries (BORD-1097 API-08).
const createAdminClientMock = vi.hoisted(() =>
	vi.fn(() => {
		throw new Error("getRuntimeIdentity must not read the database");
	}),
);

vi.mock("./admin-client", () => ({
	createAdminClient: createAdminClientMock,
}));

import { getRuntimeIdentity } from "./impl";

describe("getRuntimeIdentity", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		createAdminClientMock.mockClear();
	});

	it("returns build, environment and the provider API version from env only", () => {
		vi.stubEnv("WHATSAPP_META_API_VERSION", "v23.0");

		expect(getRuntimeIdentity()).toEqual({
			buildVersion: expect.any(String),
			environment: expect.stringMatching(/^(production|preview|development)$/),
			providerApiVersion: "v23.0",
		});
		expect(createAdminClientMock).not.toHaveBeenCalled();
	});

	it("falls back to the legacy provider API version variable like getRuntimeStatus", () => {
		vi.stubEnv("WHATSAPP_META_API_VERSION", "");
		vi.stubEnv("WHATSAPP_PROVIDER_API_VERSION", "v22.0");

		expect(getRuntimeIdentity().providerApiVersion).toBe("v22.0");
	});

	it("warns about a conflicting legacy provider API version once per process, not per call", async () => {
		vi.stubEnv("WHATSAPP_META_API_VERSION", "v23.0");
		vi.stubEnv("WHATSAPP_PROVIDER_API_VERSION", "v21.0");
		// A fresh module graph, so an earlier warning cannot have set the flag.
		vi.resetModules();
		const fresh = await import("./impl");
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		try {
			// Every AppShell render and /health probe calls this.
			for (let call = 0; call < 5; call += 1) {
				expect(fresh.getRuntimeIdentity().providerApiVersion).toBe("v23.0");
			}
			const deprecations = warn.mock.calls.filter(([message]) =>
				String(message).includes("WHATSAPP_PROVIDER_API_VERSION"),
			);
			expect(deprecations).toHaveLength(1);
		} finally {
			warn.mockRestore();
		}
	});
});
