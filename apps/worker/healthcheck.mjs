// BORD-1089: container health check for the worker (ECS task definition
// healthCheck / Dockerfile HEALTHCHECK). Plain Node, no dependencies and no
// TypeScript loader, so it is cheap to run every few seconds.
// Exit 0 when GET http://127.0.0.1:$WORKER_HEALTH_PORT/healthz answers 200
// within WORKER_HEALTHCHECK_TIMEOUT_MS (default 3000), otherwise exit 1.
import http from "node:http";

const port = Number.parseInt(process.env.WORKER_HEALTH_PORT || "8080", 10);
const timeoutMs = Number.parseInt(
	process.env.WORKER_HEALTHCHECK_TIMEOUT_MS || "3000",
	10,
);

const request = http.get(
	{ host: "127.0.0.1", port, path: "/healthz", timeout: timeoutMs },
	(response) => {
		response.resume();
		process.exit(response.statusCode === 200 ? 0 : 1);
	},
);
request.on("timeout", () => {
	request.destroy();
	process.exit(1);
});
request.on("error", () => process.exit(1));
