import { describe, expect, it } from "vitest";
import {
	REALTIME_DEFAULT_PUBLISH_TIMEOUT_MS,
	REALTIME_DEFAULT_REGION,
	RealtimeConfigError,
	readRealtimeServerEnv,
} from "./env";
import { HTTP_DOMAIN, ROLE_ARN } from "./test-fakes";

describe("readRealtimeServerEnv (ADR §6; defaults = today's behaviour)", () => {
	it("an empty env is the Supabase path with documented defaults", () => {
		expect(readRealtimeServerEnv({})).toEqual({
			backend: "supabase",
			httpDomain: null,
			region: "eu-south-1",
			roleArn: null,
			publishTimeoutMs: 2000,
			onVercel: false,
		});
		expect(REALTIME_DEFAULT_REGION).toBe("eu-south-1");
		expect(REALTIME_DEFAULT_PUBLISH_TIMEOUT_MS).toBe(2000);
	});

	it("reads every variable (trimmed; backend via resolveRealtimeBackend)", () => {
		expect(
			readRealtimeServerEnv({
				REALTIME_BACKEND: " BOTH ",
				REALTIME_APPSYNC_HTTP_DOMAIN: ` ${HTTP_DOMAIN.toUpperCase()} `,
				REALTIME_AWS_REGION: "eu-south-1",
				REALTIME_AWS_ROLE_ARN: ` ${ROLE_ARN} `,
				REALTIME_PUBLISH_TIMEOUT_MS: "1500",
				VERCEL: "1",
			}),
		).toEqual({
			backend: "both",
			httpDomain: HTTP_DOMAIN,
			region: "eu-south-1",
			roleArn: ROLE_ARN,
			publishTimeoutMs: 1500,
			onVercel: true,
		});
		expect(readRealtimeServerEnv({ REALTIME_BACKEND: "appsync" }).backend).toBe(
			"appsync",
		);
		expect(readRealtimeServerEnv({ REALTIME_BACKEND: "on" }).backend).toBe(
			"supabase",
		);
		expect(readRealtimeServerEnv({ VERCEL: "true" }).onVercel).toBe(false);
	});

	it("accepts only <id>.appsync-api.<region>.amazonaws.com", () => {
		for (const bad of [
			"https://abc.appsync-api.eu-south-1.amazonaws.com",
			"abc.appsync-api.eu-south-1.amazonaws.com/event",
			"abc.appsync-realtime-api.eu-south-1.amazonaws.com",
			"realtime.example.com",
			"abc.appsync-api.eu-south-1.amazonaws.com.evil.test",
			"a_b.appsync-api.eu-south-1.amazonaws.com",
			".appsync-api.eu-south-1.amazonaws.com",
		]) {
			expect(() =>
				readRealtimeServerEnv({ REALTIME_APPSYNC_HTTP_DOMAIN: bad }),
			).toThrow(RealtimeConfigError);
		}
		expect(
			readRealtimeServerEnv({ REALTIME_APPSYNC_HTTP_DOMAIN: "" }).httpDomain,
		).toBeNull();
	});

	it("the domain's region must be the signing region", () => {
		expect(() =>
			readRealtimeServerEnv({
				REALTIME_APPSYNC_HTTP_DOMAIN: "abc.appsync-api.eu-west-1.amazonaws.com",
			}),
		).toThrow(/eu-west-1.*REALTIME_AWS_REGION.*eu-south-1/);
		expect(() =>
			readRealtimeServerEnv({ REALTIME_AWS_REGION: "Milan" }),
		).toThrow(/REALTIME_AWS_REGION/);
	});

	it("bounds REALTIME_PUBLISH_TIMEOUT_MS to 100..10000 and rejects non-integers", () => {
		const timeout = (value: string) =>
			readRealtimeServerEnv({ REALTIME_PUBLISH_TIMEOUT_MS: value })
				.publishTimeoutMs;
		expect(timeout("")).toBe(2000);
		expect(timeout("50")).toBe(100);
		expect(timeout("999999")).toBe(10_000);
		expect(timeout(" 750 ")).toBe(750);
		for (const bad of ["2s", "-1", "1e3", "12.5"]) {
			expect(() => timeout(bad)).toThrow(/REALTIME_PUBLISH_TIMEOUT_MS/);
		}
	});
});
