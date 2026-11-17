import "./load-env";
import { listDeadLetterOutboxJobs } from "@repo/database";

/**
 * BORD-1089 / BORD-44: inspect dead-lettered outbox jobs (read-only).
 *
 *   pnpm --filter worker dead-letter:list [--limit 50] [--job-type message.dispatch] [--workspace <uuid>]
 *
 * Prints one JSON line per job: ids, type, attempt counters, timestamps and a
 * truncated last error. Payloads are never read. Needs the worker's Supabase
 * service-role environment.
 */
const readFlag = (name: string): string | undefined => {
	const index = process.argv.indexOf(`--${name}`);
	return index >= 0 ? process.argv[index + 1] : undefined;
};

const main = async () => {
	const limit = Number.parseInt(readFlag("limit") ?? "50", 10);
	const rows = await listDeadLetterOutboxJobs({
		limit: Number.isFinite(limit) ? limit : 50,
		jobType: readFlag("job-type"),
		workspaceId: readFlag("workspace"),
	});
	for (const row of rows) {
		console.log(
			JSON.stringify({
				...row,
				lastError: row.lastError?.slice(0, 300) ?? null,
			}),
		);
	}
	console.error(`${rows.length} dead-lettered job(s)`);
};

main().catch((error: unknown) => {
	console.error(
		"dead-letter:list failed:",
		error instanceof Error ? error.message : String(error),
	);
	process.exit(1);
});
