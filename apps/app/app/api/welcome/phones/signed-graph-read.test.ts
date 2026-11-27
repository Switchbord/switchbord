// @vitest-environment node

import { randomUUID } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import { getEventListeners, once } from "node:events";
import {
	createSecureServer,
	type IncomingHttpHeaders,
	type ServerHttp2Stream,
} from "node:http2";
import type { AddressInfo, Socket } from "node:net";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	it,
	vi,
} from "vitest";
import { loopbackIdentity, target } from "./signed-graph.fixture";
import { signedGraphRead } from "./signed-graph-read";

const origin = "https://graph.facebook.com";
const url = new URL(`/phones?appsecret_proof=${randomUUID()}`, origin);
const authorization = `Bearer ${randomUUID()}`;
vi.mock("node:http2", async (importOriginal) => {
	const { loopbackH2 } = await import("./signed-graph.fixture");
	return loopbackH2(await importOriginal<typeof import("node:http2")>());
});

const identity = loopbackIdentity();
const server = createSecureServer(identity);
const sockets = new Set<Socket>();
let controller: AbortController;
let requests = 0;
let connections = 0;
let reply: (stream: ServerHttp2Stream, headers: IncomingHttpHeaders) => void;
beforeAll(async () => {
	server.on("connection", (socket) => {
		connections++;
		sockets.add(socket);
		socket.once("close", () => sockets.delete(socket));
	});
	server.on("session", (session) =>
		session.on("stream", (stream, headers) => {
			requests++;
			reply(stream, headers);
		}),
	);
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	target.origin = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => {
	controller = new AbortController();
	target.ca = identity.cert;
	target.servername = "fixture.invalid";
	target.attempts = requests = connections = 0;
	reply = (stream) => stream.end("{}");
});
afterEach(async () => {
	try {
		// Assert peer closure *before* fixture cleanup, including failed TLS handshakes.
		await expect
			.poll(() => [
				sockets.size,
				getEventListeners(controller.signal, "abort").length,
			])
			.toEqual([0, 0]);
	} finally {
		for (const socket of sockets) socket.destroy();
	}
});
afterAll(async () => {
	await new Promise<void>((resolve) => server.close(() => resolve()));
});

const read = (input = url) =>
	signedGraphRead(input, authorization, controller.signal);
// Never hand Vitest a raw URL, header, response, or provider/abort error on failure.
const privateFailure = (work: Promise<unknown>) =>
	work.then(
		() => false,
		(e: unknown) =>
			e instanceof Error && e.message === "signed_discovery_read_failed",
	);
const success = <T>(work: Promise<T>) =>
	work.catch(() => {
		throw new Error("unexpected transport failure (redacted)");
	});
function readerOf(res: Response) {
	if (!res.body) throw new Error("missing response body");
	return res.body.getReader();
}

it("pins the GET and sends the original path, query and authorization", async () => {
	let matches = false;
	reply = (stream, headers) => {
		matches =
			headers[":method"] === "GET" &&
			headers[":path"] === url.pathname + url.search &&
			headers.authorization === authorization;
		stream.end("{}");
	};
	const res = await success(read());
	expect(res.status).toBe(200);
	expect(matches).toBe(true);
	expect(requests).toBe(1);
	expect(target.attempts).toBe(1);
});

it("rejects other origins, userinfo and fragments before connecting", async () => {
	for (const input of [
		"http://graph.facebook.com",
		"https://other.invalid",
		`${origin}:8443`,
		"https://user@graph.facebook.com",
		`${origin}/#fragment`,
	]) {
		expect(await privateFailure(read(new URL(input)))).toBe(true);
	}
	expect(target.attempts).toBe(0);
});

it("rejects a redirect without a second request even to the pinned origin", async () => {
	reply = (stream) => {
		stream.respond(
			requests === 1
				? { ":status": 307, location: `${origin}/next` }
				: { ":status": 200 },
		);
		stream.end();
	};
	expect(await privateFailure(read())).toBe(true);
	expect(requests).toBe(1);
	expect(target.attempts).toBe(1);
});

it.each([
	"untrusted certificate",
	"wrong name",
])("sends zero HTTP/2 requests for %s", async (fault) => {
	if (fault === "wrong name") target.servername = "other.invalid";
	else target.ca = undefined;
	expect(await privateFailure(read())).toBe(true);
	expect(connections).toBe(1);
	expect(requests).toBe(0);
});

it("preserves provider status and UTF-8 split inside a character", async () => {
	const bytes = Buffer.from("☕");
	let peer!: ServerHttp2Stream;
	reply = (stream) => {
		peer = stream;
		stream.respond({ ":status": 429 });
		stream.write(bytes.subarray(0, 1));
	};
	const res = await success(read());
	expect(res.status).toBe(429);
	// Receipt on a tee branch makes the DATA boundary deterministic (no sleeps).
	const reader = readerOf(res.clone());
	expect((await success(reader.read())).value?.length).toBe(1);
	peer.end(bytes.subarray(1));
	expect((await success(res.text())) === "☕").toBe(true);
	await success(reader.cancel());
});

const cap = 512 * 1024;
it("accepts exactly 512 KiB", async () => {
	reply = (stream) => stream.end(Buffer.alloc(cap, "é"));
	const res = await success(read());
	expect((await success(res.arrayBuffer())).byteLength).toBe(cap);
});
it("fails the body on byte 512 KiB + 1 without waiting for EOF", async () => {
	reply = (stream) => {
		stream.write(Buffer.alloc(cap, "é"));
		stream.write("!");
	};
	const res = await success(read());
	expect(await privateFailure(res.arrayBuffer())).toBe(true);
});

it("aborts while waiting for headers", async () => {
	reply = () => controller.abort(new Error(authorization));
	expect(await privateFailure(read())).toBe(true);
	expect(requests).toBe(1);
});

it.each([
	"caller abort",
	"truncated response",
	"reader cancel",
])("closes a partial body on %s", async (action) => {
	let peer!: ServerHttp2Stream;
	reply = (stream) => {
		peer = stream;
		stream.respond({ ":status": 200, "content-length": 12 });
		stream.write("partial");
	};
	const res = await success(read());
	const reader = readerOf(res);
	expect((await success(reader.read())).done).toBe(false);
	if (action === "reader cancel") {
		await success(reader.cancel());
	} else {
		const failed = privateFailure(reader.read());
		if (action === "truncated response") peer.end();
		else controller.abort(new Error(authorization));
		expect(await failed).toBe(true);
	}
});

it.each([
	"net.client.socket",
	...[
		"created",
		"start",
		"error",
		"finish",
		"close",
		"bodySent",
		"bodyChunkSent",
	].map((event) => `http2.client.stream.${event}`),
])("refuses %s subscribers before connecting", async (name) => {
	const dc = channel(name);
	const observer = () => {};
	dc.subscribe(observer);
	try {
		expect(await privateFailure(read())).toBe(true);
		expect(target.attempts).toBe(0);
		expect(requests).toBe(0);
	} finally {
		dc.unsubscribe(observer);
	}
});

it("rechecks diagnostics subscriptions after dialing, before sending", async () => {
	const dc = channel("http2.client.stream.created");
	let publications = 0;
	const observer = () => {
		publications++;
	};
	const subscribe = () => dc.subscribe(observer);
	server.once("connection", subscribe);
	try {
		expect(await privateFailure(read())).toBe(true);
		expect(connections).toBe(1);
		expect(requests).toBe(0);
		expect(publications).toBe(0);
	} finally {
		server.off("connection", subscribe);
		dc.unsubscribe(observer);
	}
});
