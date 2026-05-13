import {
	createMobileDiagnostics,
	parseMobileConfig,
	redactMobileConfig,
} from "./mobile-config";

describe("mobile public config", () => {
	it("does not require Supabase API keys, service-role keys, or workspace ids", () => {
		const config = parseMobileConfig({});

		expect(config.publicSupabaseUrl).toBeNull();
		expect(config.diagnostics.requiresApiKey).toBe(false);
		expect(config.diagnostics.requiresServiceRoleKey).toBe(false);
		expect(config.diagnostics.requiresWorkspaceId).toBe(false);
	});

	it("accepts only URL-shaped public Supabase config", () => {
		const config = parseMobileConfig({
			EXPO_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
		});

		expect(config.publicSupabaseUrl).toBe("https://example.supabase.co/");
		expect(config.diagnostics.publicSupabaseUrlStatus).toBe("configured");
		expect(config.issues).toEqual([]);
	});

	it("represents absent and malformed public URLs safely in diagnostics", () => {
		const absent = createMobileDiagnostics(parseMobileConfig({}));
		const malformed = createMobileDiagnostics(
			parseMobileConfig({ EXPO_PUBLIC_SUPABASE_URL: "not-a-url" }),
		);

		expect(absent.publicSupabaseUrlStatus).toBe("missing");
		expect(absent.canAttemptNetworkRequests).toBe(false);
		expect(malformed.publicSupabaseUrlStatus).toBe("invalid");
		expect(malformed.issues).toContain(
			"EXPO_PUBLIC_SUPABASE_URL must be an absolute http(s) URL.",
		);
	});

	it("redacts unexpected secret-like input from diagnostics", () => {
		const config = parseMobileConfig({
			EXPO_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
			SUPABASE_SERVICE_ROLE_KEY: "service-role-secret",
			SUPABASE_ANON_KEY: "anon-key",
			SWITCHBORD_WORKSPACE_ID: "workspace-secret",
		});

		expect(config.securityWarnings).toEqual([
			"Ignored non-public Supabase API key input.",
			"Ignored service-role key input; mobile builds must never receive it.",
			"Ignored workspace id input; workspace selection must happen after auth.",
		]);
		expect(JSON.stringify(redactMobileConfig(config))).not.toContain(
			"service-role-secret",
		);
		expect(JSON.stringify(redactMobileConfig(config))).not.toContain(
			"anon-key",
		);
		expect(JSON.stringify(redactMobileConfig(config))).not.toContain(
			"workspace-secret",
		);
	});
});
