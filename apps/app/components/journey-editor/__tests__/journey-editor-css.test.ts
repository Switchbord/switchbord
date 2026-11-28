// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/*
 * React Flow's stylesheet is render-blocking CSS. The root layout imported it,
 * so every route downloaded it although only the journey editor
 * (/journeys/[id]) renders React Flow. It now comes with the editor shell.
 */
const appDir = path.resolve(import.meta.dirname, "../../..");
const editorDir = path.join(appDir, "components/journey-editor");
const read = (file: string) => readFileSync(path.join(appDir, file), "utf8");

const sourceFiles = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			return ["node_modules", ".next", "__tests__"].includes(entry.name)
				? []
				: sourceFiles(full);
		}
		return /\.(ts|tsx|css)$/.test(entry.name) && !/\.test\./.test(entry.name)
			? [full]
			: [];
	});

describe("journey editor CSS", () => {
	it("is not imported by the root layout", () => {
		const layout = read("app/layout.tsx");
		expect(layout).not.toMatch(/journey-editor\.css|@xyflow/);
	});

	it("is imported by the editor shell, which /journeys/[id] renders", () => {
		expect(read("components/journey-editor/journey-editor-shell.tsx")).toMatch(
			/^import "\.\/journey-editor\.css";$/m,
		);
		expect(read("app/journeys/[id]/page.tsx")).toContain(
			'from "@/components/journey-editor/journey-editor-shell"',
		);
	});

	it("still loads React Flow's stylesheet and the app overrides", () => {
		const css = read("components/journey-editor/journey-editor.css");
		expect(css).toMatch(/^@import "@xyflow\/react\/dist\/style\.css";$/m);
		expect(css).toContain(".journey-editor-canvas .react-flow__background");
	});

	it("is the only React Flow stylesheet, and React Flow lives in the editor", () => {
		const offenders = sourceFiles(appDir)
			.filter((file) => !file.startsWith(editorDir + path.sep))
			.filter((file) =>
				/["']@xyflow\/react[^"']*["']/.test(readFileSync(file, "utf8")),
			)
			.map((file) => path.relative(appDir, file));
		expect(offenders).toEqual([]);
	});
});
