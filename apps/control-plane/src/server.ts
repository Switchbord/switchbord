import "./load-env";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { ingestMetaWebhook, resolveWorkspaceSecret } from "@repo/database";
import type { Json } from "@repo/database/types";
import {
	JobQueue,
	parseControlPlaneEnv,
	type WebhookEnvelope,
	type WebhookEvent,
} from "@repo/domain";
import { createLogger } from "@repo/observability";
import Fastify, { type FastifyInstance } from "fastify";

const logger = createLogger("control-plane");

export interface ControlPlaneContext {
	server: FastifyInstance;
	env: ReturnType<typeof parseControlPlaneEnv>;
	queue: JobQueue;
}

export const createControlPlaneServer = (
	envOverride?: Parameters<typeof parseControlPlaneEnv>[0],
): ControlPlaneContext => {
	const env = parseControlPlaneEnv(envOverride);
	const server = Fastify({
		logger: false,
	});
	const queue = new JobQueue();

	server.get("/health", async () => ({
		status: "ok",
		uptime: process.uptime(),
		version: process.env.npm_package_version ?? "0.1",
	}));

	server.get("/runtime", async () => ({
		status: "ok",
		queue: queue.stats(),
		env: {
			port: env.CONTROL_PLANE_PORT,
			features: env.FEATURE_FLAGS.split(",").filter(Boolean),
		},
	}));

	server.post("/webhooks/meta", async (request, reply) => {
		const rawBody = JSON.stringify(
			(request.body as WebhookEnvelope | undefined) ?? {},
		);
		const signingSecret =
			(await resolveWorkspaceSecret("webhook-signing-secret").catch(
				() => undefined,
			)) ?? env.WEBHOOK_SIGNATURE_SECRET;
		const signature =
			(request.headers["x-hub-signature-256"] as string | undefined) ?? "";
		const expected = `sha256=${createHmac("sha256", signingSecret).update(rawBody).digest("hex")}`;

		// Use timing-safe comparison to prevent timing-based signature oracle attacks.
		const signatureBuffer = Buffer.from(signature, "utf8");
		const expectedBuffer = Buffer.from(expected, "utf8");
		const signatureValid =
			signatureBuffer.length === expectedBuffer.length &&
			timingSafeEqual(signatureBuffer, expectedBuffer);

		if (!signatureValid) {
			logger.warn("Webhook signature mismatch", { signature, expected });
			return reply.code(401).send({ status: "unauthorized" });
		}

		const event: WebhookEvent = {
			id: (request.body as WebhookEnvelope).entry?.[0]?.id ?? randomUUID(),
			payload: request.body as WebhookEnvelope,
			receivedAt: new Date().toISOString(),
		};

		const ingestion = await ingestMetaWebhook({
			source: "meta",
			topic: "meta_webhook",
			signatureHeader: signature,
			signatureValid: true,
			payload: event.payload as unknown as Json,
		});

		queue.enqueue({ type: "webhook", payload: event });
		logger.info("Webhook accepted", { eventId: event.id });

		return { status: "queued", eventId: event.id, ingestion };
	});

	return { server, env, queue };
};

if (import.meta.main) {
	const context = createControlPlaneServer();
	const { server, env } = context;
	server.listen({ port: env.CONTROL_PLANE_PORT }, (err, address) => {
		if (err) {
			logger.error("Failed to start control-plane server", { err });
			process.exit(1);
		}
		logger.info("Control-plane ready", { address });
	});
}
