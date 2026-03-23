import { expect, test } from "vitest";
import { GET } from "../app/health/route";

test("Health Check", async () => {
	const response = await GET();
	expect(response.status).toBe(200);
	expect(await response.json()).toMatchObject({
		ok: true,
		service: "api",
		buildVersion: expect.any(String),
		environment: expect.any(String),
		timestamp: expect.any(String),
	});
});
