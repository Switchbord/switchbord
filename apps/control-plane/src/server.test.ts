import { describe, expect, test } from "vitest";
import { createControlPlaneServer } from "./server";

describe("control-plane server", () => {
	test("health route returns ok", async () => {
		const { server } = createControlPlaneServer({
			NODE_ENV: "test",
			WEBHOOK_SIGNATURE_SECRET: "super-secret-test-key",
			CONTROL_PLANE_PORT: "4001",
		});
		await server.ready();

		try {
			const response = await server.inject({
				method: "GET",
				url: "/health",
			});

			expect(response.statusCode).toBe(200);
			expect(response.json()).toMatchObject({ status: "ok" });
		} finally {
			await server.close();
		}
	});

	test("webhook rejects bad signature", async () => {
		const { server } = createControlPlaneServer({
			NODE_ENV: "test",
			WEBHOOK_SIGNATURE_SECRET: "super-secret-test-key",
			CONTROL_PLANE_PORT: "4002",
		});
		await server.ready();

		try {
			const response = await server.inject({
				method: "POST",
				url: "/webhooks/meta",
				headers: {
					"x-hub-signature-256": "sha256=invalid",
				},
				payload: {
					object: "whatsapp_business_account",
					entry: [],
				},
			});

			expect(response.statusCode).toBe(401);
		} finally {
			await server.close();
		}
	});
});
