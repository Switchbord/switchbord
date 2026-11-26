// Used only in the parity test's child process. Run the public CLI normally
// but replace the hidden prompt and curl; never launch either executable.
import childProcess from "node:child_process";
import { readFileSync, writeSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const pages = JSON.parse(readFileSync(0, "utf8"));
Object.defineProperty(process.stdin, "isTTY", { value: true });
Object.defineProperty(process.stderr, "isTTY", { value: true });
childProcess.execFileSync = (file, args) => {
	if (file === "python3") return "fixture-token";
	if (file !== "curl") throw new Error("unexpected executable");
	// Separate the request transcript from the operator's stdout/stderr.
	writeSync(3, `${args.at(-1)}\n`);
	const page = pages.shift();
	if (!page) throw new Error("unexpected read");
	return `${page.text}\n${page.status}`;
};
syncBuiltinESMExports();
