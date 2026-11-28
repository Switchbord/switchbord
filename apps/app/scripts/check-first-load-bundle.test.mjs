// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	FIRST_LOAD_RULES,
	findFirstLoadViolations,
} from "./check-first-load-bundle.mjs";

const chunks = {
	".next/static/chunks/app.js": "console.log('app')",
	".next/static/chunks/crypto.js": "exports.createDiffieHellman=function(){}",
	".next/static/chunks/zod.js": 'const c={invalid_type:"invalid_type"}',
};
const readChunk = (chunk) => chunks[chunk];

describe("check-first-load-bundle", () => {
	it("guards /inbox against crypto-browserify and /sign-in against zod", () => {
		expect(
			FIRST_LOAD_RULES.map(({ route, marker }) => [route, marker]),
		).toEqual([
			["/inbox", "createDiffieHellman"],
			["/sign-in/[[...sign-in]]", "invalid_type"],
		]);
	});

	it("passes when no first-load chunk has a marker", () => {
		const stats = [
			{ route: "/inbox", firstLoadChunkPaths: [".next/static/chunks/app.js"] },
			{
				route: "/sign-in/[[...sign-in]]",
				firstLoadChunkPaths: [".next/static/chunks/app.js"],
			},
			// Lazy chunks are not first-load: other routes may still have them.
			{
				route: "/journeys/[id]",
				firstLoadChunkPaths: [".next/static/chunks/crypto.js"],
			},
		];
		expect(findFirstLoadViolations(stats, readChunk)).toEqual([]);
	});

	it("reports each offending chunk", () => {
		const stats = [
			{
				route: "/inbox",
				firstLoadChunkPaths: [
					".next/static/chunks/app.js",
					".next/static/chunks/crypto.js",
				],
			},
			{
				route: "/sign-in/[[...sign-in]]",
				firstLoadChunkPaths: [".next/static/chunks/zod.js"],
			},
		];
		expect(
			findFirstLoadViolations(stats, readChunk).map(({ route, chunk }) => [
				route,
				chunk,
			]),
		).toEqual([
			["/inbox", ".next/static/chunks/crypto.js"],
			["/sign-in/[[...sign-in]]", ".next/static/chunks/zod.js"],
		]);
	});

	it("fails when a guarded route is missing from the stats", () => {
		const stats = [
			{ route: "/inbox", firstLoadChunkPaths: [".next/static/chunks/app.js"] },
		];
		expect(findFirstLoadViolations(stats, readChunk)).toEqual([
			expect.objectContaining({
				route: "/sign-in/[[...sign-in]]",
				chunk: null,
			}),
		]);
	});
});
