import { beforeEach, describe, expect, it, vi } from "vitest";

import {
	resetAutoArchiveSweepErrorState,
	runAutoArchiveSweep,
} from "./auto-archive-sweep";

type RpcResult = { data: number | null; error: { message: string } | null };

const adminWithRpc = (results: RpcResult[]) => {
	let call = 0;
	return {
		rpc: vi.fn(async () => {
			const r = results[Math.min(call, results.length - 1)];
			call += 1;
			return r;
		}),
	} as never;
};

describe("runAutoArchiveSweep", () => {
	beforeEach(() => {
		resetAutoArchiveSweepErrorState();
		vi.restoreAllMocks();
	});

	it("returns the archived count on success", async () => {
		const admin = adminWithRpc([{ data: 7, error: null }]);
		await expect(runAutoArchiveSweep(admin)).resolves.toBe(7);
	});

	it("returns 0 and never throws on RPC error", async () => {
		const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const admin = adminWithRpc([
			{ data: null, error: { message: "PGRST202 missing function" } },
		]);
		await expect(runAutoArchiveSweep(admin)).resolves.toBe(0);
		expect(errSpy).toHaveBeenCalledTimes(1);
	});

	it("dedupes repeated identical RPC errors and logs recovery once", async () => {
		const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		const admin = adminWithRpc([
			{ data: null, error: { message: "boom" } },
			{ data: null, error: { message: "boom" } },
			{ data: 0, error: null },
		]);
		await runAutoArchiveSweep(admin);
		await runAutoArchiveSweep(admin);
		expect(errSpy).toHaveBeenCalledTimes(1);
		await runAutoArchiveSweep(admin);
		expect(logSpy).toHaveBeenCalledWith("[auto-archive-sweep] RPC recovered");
	});

	it("treats null data as zero archived", async () => {
		const admin = adminWithRpc([{ data: null, error: null }]);
		await expect(runAutoArchiveSweep(admin)).resolves.toBe(0);
	});
});
