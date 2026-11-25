import { describe, expect, it } from "vitest";
import { resolveAuthBackend, resolveAuthRequestTimeoutMs } from "./backend";

describe("resolveAuthBackend (BORD-1112 AUTH_BACKEND flag)", () => {
	it.each([
		["cognito", "cognito"],
		["Cognito", "cognito"],
		[" cognito ", "cognito"],
		["COGNITO\n", "cognito"],
		["cognitox", "supabase"],
		["cognito-x", "supabase"],
		["supabase", "supabase"],
		["", "supabase"],
		["   ", "supabase"],
		["true", "supabase"],
	] as const)("AUTH_BACKEND=%j selects %s", (value, expected) => {
		expect(resolveAuthBackend({ AUTH_BACKEND: value })).toBe(expected);
	});

	it("defaults to supabase (today) when AUTH_BACKEND is unset", () => {
		expect(resolveAuthBackend({})).toBe("supabase");
	});

	it("reads process.env by default", () => {
		const previous = process.env.AUTH_BACKEND;
		try {
			process.env.AUTH_BACKEND = " Cognito ";
			expect(resolveAuthBackend()).toBe("cognito");
			delete process.env.AUTH_BACKEND;
			expect(resolveAuthBackend()).toBe("supabase");
		} finally {
			if (previous === undefined) {
				delete process.env.AUTH_BACKEND;
			} else {
				process.env.AUTH_BACKEND = previous;
			}
		}
	});
});

describe("resolveAuthRequestTimeoutMs (AUTH_PROXY_GETUSER_TIMEOUT_MS rules)", () => {
	it.each([
		[undefined, 2000],
		["", 2000],
		["abc", 2000],
		["500", 500],
		["5", 250],
		["250", 250],
		["8000", 8000],
		["99999", 8000],
	] as const)("AUTH_PROXY_GETUSER_TIMEOUT_MS=%j -> %i ms", (value, expected) => {
		expect(
			resolveAuthRequestTimeoutMs({ AUTH_PROXY_GETUSER_TIMEOUT_MS: value }),
		).toBe(expected);
	});
});
