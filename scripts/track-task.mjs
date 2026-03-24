import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const timestamp = () => new Date().toISOString();
const cwd = process.cwd();

const TASKS = {
	build: {
		repo: ["pnpm", ["build"]],
		api: ["pnpm", ["--filter", "api", "build"]],
		app: ["pnpm", ["--filter", "app", "build"]],
		controlPlane: ["pnpm", ["--filter", "control-plane", "build"]],
		docs: ["pnpm", ["docs:build"]],
		storybook: ["pnpm", ["--filter", "storybook", "build"]],
		web: ["pnpm", ["--filter", "web", "build"]],
		worker: ["pnpm", ["--filter", "worker", "build"]],
	},
	typecheck: {
		repo: ["pnpm", ["typecheck"]],
		api: ["pnpm", ["--filter", "api", "typecheck"]],
		app: ["pnpm", ["--filter", "app", "typecheck"]],
		auth: ["pnpm", ["--filter", "@repo/auth", "typecheck"]],
		controlPlane: ["pnpm", ["--filter", "control-plane", "typecheck"]],
		database: ["pnpm", ["--filter", "@repo/database", "typecheck"]],
		designSystem: ["pnpm", ["--filter", "@repo/design-system", "typecheck"]],
		domain: ["pnpm", ["--filter", "@repo/domain", "typecheck"]],
		storybook: ["pnpm", ["--filter", "storybook", "typecheck"]],
		web: ["pnpm", ["--filter", "web", "typecheck"]],
		whatsapp: ["pnpm", ["--filter", "@repo/whatsapp", "typecheck"]],
		worker: ["pnpm", ["--filter", "worker", "typecheck"]],
	},
};

const formatTargets = (task) => Object.keys(TASKS[task]).join(", ");

const task = process.argv[2] ?? "build";
const target = process.argv[3] ?? "repo";

if (!(task in TASKS)) {
	console.error(
		`Unknown task "${task}". Supported tasks: ${Object.keys(TASKS).join(", ")}`,
	);
	process.exit(1);
}

if (!(target in TASKS[task])) {
	console.error(
		`Unknown target "${target}" for task "${task}". Supported targets: ${formatTargets(task)}`,
	);
	process.exit(1);
}

const [command, args] = TASKS[task][target];
const logsDirectory = path.join(cwd, "logs", "tracked");
fs.mkdirSync(logsDirectory, { recursive: true });

const safeTimestamp = timestamp().replaceAll(":", "-");
const logPath = path.join(
	logsDirectory,
	`${safeTimestamp}-${task}-${target}.log`,
);
const latestPath = path.join(logsDirectory, `latest-${task}-${target}.log`);
const logStream = fs.createWriteStream(logPath, { flags: "a" });

const writeLine = (line) => {
	const stampedLine = `[${timestamp()}] ${line}`;
	process.stdout.write(`${stampedLine}\n`);
	logStream.write(`${stampedLine}\n`);
};

const updateLatestPointer = () => {
	try {
		if (fs.existsSync(latestPath)) {
			fs.unlinkSync(latestPath);
		}
		fs.symlinkSync(path.basename(logPath), latestPath);
	} catch {
		fs.writeFileSync(latestPath, `${path.basename(logPath)}\n`, "utf8");
	}
};

updateLatestPointer();

let buffer = "";
let latestStage = `starting ${task}:${target}`;
let lastOutputAt = Date.now();
const startedAt = Date.now();

const stagePatterns = [
	{
		label: "storybook",
		match: /\[webpack\.Progress\]\s+(\d+)%\s+(.*)$/i,
	},
	{
		label: "next",
		match:
			/(Creating an optimized production build|Compiled successfully|Running TypeScript|Collecting page data|Generating static pages|Finalizing page optimization)/,
	},
	{
		label: "mintlify",
		match:
			/(checking for broken links|validating build|success build validation passed)/i,
	},
	{
		label: "tsc",
		match: /(tsc --noEmit|tsc --noEmit --emitDeclarationOnly false)/,
	},
	{
		label: "tsup",
		match: /(ESM Build start|Build success)/i,
	},
	{
		label: "turbo",
		match: /(Running build in|Running typecheck in|Tasks:\s+\d+\s+successful)/,
	},
];

const updateStage = (line) => {
	for (const pattern of stagePatterns) {
		const matched = line.match(pattern.match);
		if (matched) {
			latestStage =
				pattern.label === "storybook"
					? `storybook ${matched[1]}% ${matched[2]}`
					: `${pattern.label}: ${matched[0]}`;
			break;
		}
	}
};

const flushBuffer = () => {
	const lines = buffer.split(/\r?\n/);
	buffer = lines.pop() ?? "";

	for (const line of lines) {
		if (!line.trim()) {
			continue;
		}
		lastOutputAt = Date.now();
		updateStage(line);
		writeLine(line);
	}
};

writeLine(`tracking ${task}:${target}`);
writeLine(`command: ${command} ${args.join(" ")}`);
writeLine(`log file: ${logPath}`);

const child = spawn(command, args, {
	cwd,
	env: process.env,
	stdio: ["ignore", "pipe", "pipe"],
});

const heartbeat = setInterval(() => {
	const elapsedSeconds = Math.round((Date.now() - startedAt) / 1000);
	const idleSeconds = Math.round((Date.now() - lastOutputAt) / 1000);
	writeLine(
		`heartbeat: elapsed=${elapsedSeconds}s idle=${idleSeconds}s stage=${latestStage}`,
	);
}, 60_000);

for (const stream of [child.stdout, child.stderr]) {
	stream.on("data", (chunk) => {
		buffer += chunk.toString();
		flushBuffer();
	});
}

child.on("close", (code, signal) => {
	flushBuffer();
	clearInterval(heartbeat);
	const elapsedSeconds = Math.round((Date.now() - startedAt) / 1000);

	if (signal) {
		writeLine(
			`task terminated by signal ${signal} after ${elapsedSeconds}s; see ${logPath}`,
		);
		logStream.end();
		process.exit(1);
	}

	if (code === 0) {
		writeLine(`task completed successfully in ${elapsedSeconds}s`);
		writeLine(`latest stage: ${latestStage}`);
		writeLine(`tail -f ${logPath}`);
		logStream.end();
		process.exit(0);
	}

	writeLine(`task failed with exit code ${code} after ${elapsedSeconds}s`);
	writeLine(`latest stage: ${latestStage}`);
	writeLine(`tail -f ${logPath}`);
	logStream.end();
	process.exit(code ?? 1);
});
