// @vitest-environment node
import { describe, expect, it } from "vitest";
import { settingsAuthErrorResponse } from "@/lib/settings-auth-errors";

// BORD-1130: the settings-auth require* helpers throw Error("unauthenticated")
// or Error("forbidden"). Route catches map them with this helper before any
// Sentry reporting; anything else returns null so the route keeps its own
// error path.
describe("settingsAuthErrorResponse", () => {
	it("maps Error('unauthenticated') to 401 { error: 'unauthenticated' }", async () => {
		const response = settingsAuthErrorResponse(new Error("unauthenticated"));
		expect(response?.status).toBe(401);
		await expect(response?.json()).resolves.toEqual({
			error: "unauthenticated",
		});
	});

	it("maps Error('forbidden') to 403 { error: 'forbidden' }", async () => {
		const response = settingsAuthErrorResponse(new Error("forbidden"));
		expect(response?.status).toBe(403);
		await expect(response?.json()).resolves.toEqual({ error: "forbidden" });
	});

	it.each<[string, unknown]>([
		["any other Error", new Error("database unavailable")],
		["an Error that only mentions forbidden", new Error("forbidden: quota")],
		["a bare string", "unauthenticated"],
		["an Error-like plain object", { message: "forbidden" }],
		["undefined", undefined],
	])("returns null for %s", (_label, error) => {
		expect(settingsAuthErrorResponse(error)).toBeNull();
	});
});
