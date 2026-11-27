import { hasSubscribers } from "node:diagnostics_channel";
import { connect, sensitiveHeaders } from "node:http2";
import type { TLSSocket } from "node:tls";
import { debuglog } from "node:util";

export const GRAPH_ORIGIN = "https://graph.facebook.com";
const MAX_BODY_BYTES = 512 * 1024;
const failed = () => new Error("signed_discovery_read_failed");

// Fetch resource entries and HTTP/1 client performance entries contain request
// data. HTTP/2 performance entries are counters, but its diagnostic channels
// give subscribers the stream (including sentHeaders). Never disable observers
// process-wide; decline this read instead. The Node process/agents are trusted.
const streamChannels = [
	"created",
	"start",
	"error",
	"finish",
	"close",
	"bodySent",
	"bodyChunkSent",
].map((event) => `http2.client.stream.${event}`);
const unsafeLaunch =
	/--(?:trace-tls|tls-keylog|inspect|experimental-(?:network-inspection|(?:default-)?config-file))/;
function requirePrivateTransport() {
	const options = [...process.execArgv, process.env.NODE_OPTIONS ?? ""]
		.join(" ")
		.replaceAll('"', "")
		.replaceAll("_", "-");
	if (
		process.env.NODE_DEBUG ||
		process.env.NODE_DEBUG_NATIVE ||
		debuglog("http2").enabled ||
		debuglog("tls").enabled ||
		debuglog("net").enabled ||
		process.env.SSLKEYLOGFILE ||
		process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0" ||
		unsafeLaunch.test(options) ||
		hasSubscribers("net.client.socket") ||
		streamChannels.some(hasSubscribers)
	)
		throw failed();
}

// Exactly one TLS session and one GET, no proxy/redirect/retry or caller-
// supplied connection options. The caller's phase deadline covers DNS through
// the last body byte. Return headers promptly for deadline/status diagnostics.
export async function signedGraphRead(
	url: URL,
	authorization: string | null,
	signal: AbortSignal,
): Promise<Response> {
	if (
		url.origin !== GRAPH_ORIGIN ||
		url.username ||
		url.password ||
		url.hash ||
		!authorization ||
		!/^Bearer [!-~]+$/.test(authorization) ||
		signal.aborted
	)
		throw failed();
	requirePrivateTransport();
	return new Promise<Response>((resolve, reject) => {
		const session = connect(GRAPH_ORIGIN, {
			rejectUnauthorized: true,
			settings: { enablePush: false },
		});
		let body: ReadableStreamDefaultController<Uint8Array> | undefined;
		let done = false;
		function fail() {
			if (done) return;
			done = true;
			const error = failed();
			body?.error(error);
			reject(error);
			session.destroy();
		}
		signal.addEventListener("abort", fail, { once: true });
		session.on("error", fail);
		session.once("close", () => {
			signal.removeEventListener("abort", fail);
			fail();
		});
		session.once("connect", () => {
			try {
				if (
					signal.aborted ||
					!(session.socket as TLSSocket).authorized ||
					session.alpnProtocol !== "h2"
				)
					return fail();
				requirePrivateTransport();
				const stream = session.request(
					{
						":method": "GET",
						":path": url.pathname + url.search,
						"accept-encoding": "identity",
						authorization,
						[sensitiveHeaders]: [":path", "authorization"],
					},
					{ endStream: true },
				);
				stream.on("error", fail);
				stream.once("aborted", fail);
				stream.once("close", fail);
				stream.once("response", (headers) => {
					const status = headers[":status"];
					if (
						!status ||
						status < 200 ||
						status > 599 ||
						(status >= 300 && status < 400)
					)
						return fail();
					if (status === 204 || status === 205) {
						done = true;
						resolve(new Response(null, { status }));
						session.destroy();
						return;
					}
					let bytes = 0;
					const readable = new ReadableStream<Uint8Array>({
						start(controller) {
							body = controller;
						},
						cancel: fail,
					});
					resolve(
						new Response(readable, {
							status,
							headers: { "content-type": "application/json; charset=utf-8" },
						}),
					);
					stream.on("data", (chunk: Buffer) => {
						if (done) return;
						bytes += chunk.length;
						if (bytes > MAX_BODY_BYTES) return fail();
						body?.enqueue(chunk);
					});
					stream.once("end", () => {
						if (done) return;
						if (stream.rstCode) return fail();
						done = true;
						body?.close();
						session.close();
					});
				});
			} catch {
				fail();
			}
		});
	}).catch(() => {
		throw failed();
	});
}
