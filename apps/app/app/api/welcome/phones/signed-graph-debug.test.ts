// @vitest-environment node

import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { expect, it } from "vitest";

// NODE_DEBUG is read at startup. Run the real module outside Vitest, with no
// inherited environment or loader. Only the static probe source goes in argv.
const probe = `
	import { once } from "node:events";
	import { readFileSync } from "node:fs";
	import { createServer } from "node:http";
	import http2 from "node:http2";
	import { syncBuiltinESMExports } from "node:module";

	let connects = 0;
	http2.connect = () => { connects++; throw new Error("unexpected connect"); };
	syncBuiltinESMExports();
	const { GRAPH_ORIGIN, signedGraphRead } = await import("./signed-graph-read.ts");
	const { token, proof, path } = JSON.parse(readFileSync(0, "utf8"));
	const url = new URL("/" + path + "/phone_numbers", GRAPH_ORIGIN);
	url.searchParams.set("appsecret_proof", proof);
	let refused = false;
	try {
		await signedGraphRead(url, "Bearer " + token, new AbortController().signal);
	} catch (error) {
		refused = error instanceof Error && error.message === "signed_discovery_read_failed";
	}

	if (process.env.NODE_DEBUG === "undici") {
		const server = createServer((_req, res) => res.end("control"));
		server.listen(0, "127.0.0.1");
		try {
			await once(server, "listening");
			const res = await fetch("http://127.0.0.1:" + server.address().port + "/fetch-debug-control");
			if (await res.text() !== "control") throw new Error("control failed");
		} finally {
			server.close();
			server.closeAllConnections();
		}
	}
	if (refused && connects === 0) process.stdout.write("refused before connect");
`;

it.each([
	"undici",
	"http2",
	"tls",
	"*",
])("refuses signed reads without logging credentials under NODE_DEBUG=%s", (debug) => {
	const markers = {
		token: randomUUID(),
		proof: randomBytes(32).toString("hex"),
		path: randomUUID(),
	};
	const child = spawnSync(
		process.execPath,
		["--input-type=module", "-e", probe],
		{
			cwd: import.meta.dirname,
			env: { NODE_ENV: "test", NODE_DEBUG: debug },
			input: JSON.stringify(markers),
			encoding: "utf8",
			stdio: "pipe",
			timeout: 5000,
		},
	);

	// Never hand Vitest captured output (even if the child crashed or leaked).
	expect(child.status === 0 && !child.error).toBe(true);
	expect(
		Object.values(markers).some(
			(m) => child.stdout.includes(m) || child.stderr.includes(m),
		),
	).toBe(false);
	if (debug === "undici") {
		expect(/^UNDICI \d+: .*\/fetch-debug-control/m.test(child.stderr)).toBe(
			true,
		);
	}
	expect(child.stdout === "refused before connect").toBe(true);
});
