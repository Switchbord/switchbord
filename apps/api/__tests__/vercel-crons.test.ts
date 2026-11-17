// BORD-1105: Vercel Cron calls every `crons[].path` in apps/api/vercel.json on
// the switchbord-api production deployment. A path without a route file is a
// daily 404 (the old next-forge `/cron/keep-alive` entry never had a route in
// this repo). Pin that every scheduled path resolves to a route file.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";

type CronEntry = { readonly path: string; readonly schedule: string };

const apiRoot = path.resolve(import.meta.dirname, "..");
const vercelConfig = JSON.parse(
	readFileSync(path.join(apiRoot, "vercel.json"), "utf8"),
) as { readonly crons?: readonly CronEntry[] };
const crons = vercelConfig.crons ?? [];

const routeFileFor = (cronPath: string) =>
	path.join(apiRoot, "app", ...cronPath.split("/").filter(Boolean), "route.ts");

describe("apps/api vercel.json crons", () => {
	test("schedules at least one cron", () => {
		expect(crons.length).toBeGreaterThan(0);
	});

	test.each(crons)("$path resolves to an App Router route file", ({
		path: cronPath,
	}) => {
		expect(existsSync(routeFileFor(cronPath)), routeFileFor(cronPath)).toBe(
			true,
		);
	});

	test("no longer schedules the obsolete keep-alive ping", () => {
		expect(crons.map((cron) => cron.path)).not.toContain("/cron/keep-alive");
	});
});

// BORD-1105: the rollup, spike and retention handlers existed but nothing
// scheduled them. Every job runs at most once a day (fixed minute and hour) so
// the config also deploys on a Hobby team, where sub-daily crons fail the
// deployment.
describe("apps/api vercel.json cron schedule", () => {
	const scheduled = new Map(crons.map((cron) => [cron.path, cron.schedule]));

	test.each([
		"/api/internal/cron/daily-rollup",
		"/api/internal/cron/spike-alert",
		"/api/internal/cron/retention-sweep",
		"/api/internal/cron/sync-billing",
	])("schedules %s", (cronPath) => {
		expect(scheduled.get(cronPath)).toEqual(expect.any(String));
	});

	test.each(crons)("$path runs at most once a day ($schedule)", ({
		schedule,
	}) => {
		const [minute, hour, dayOfMonth, month, dayOfWeek] = schedule.split(" ");
		expect(minute).toMatch(/^\d{1,2}$/);
		expect(hour).toMatch(/^\d{1,2}$/);
		expect([dayOfMonth, month, dayOfWeek]).toEqual(["*", "*", "*"]);
	});
});
