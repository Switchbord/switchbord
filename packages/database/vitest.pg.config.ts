import { defineConfig } from "vitest/config";

// BORD-1087 (T1): real-Postgres suites. Needs the harness from
// supabase/verification/pg-harness/up.sh; the default `vitest run` never
// picks these files up (they are *.pg-test.ts, not *.test.ts).
export default defineConfig({
	test: {
		environment: "node",
		include: ["pg-tests/**/*.pg-test.ts"],
		// The suites share one database: run files one at a time; each test
		// still uses its own random workspace.
		fileParallelism: false,
		testTimeout: 30_000,
		hookTimeout: 30_000,
	},
});
