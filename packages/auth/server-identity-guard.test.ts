/**
 * BORD-1119 static guard: server code in @repo/auth must never take identity
 * or workspace from the cookie session.
 *
 * `getSession()` only decodes the auth cookie and checks that a few fields
 * exist; nothing verifies the JWT signature. On the server, `session.user` and
 * its `app_metadata` are therefore whatever the client wrote. Identity has to
 * come from `getUser()` (or `getClaims()`), which verify the token.
 *
 * Browser-only modules ("use client") are skipped: there the session lives in
 * the user's own browser and is not an authorization input.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const PACKAGE_ROOT = path.dirname(fileURLToPath(import.meta.url));
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".turbo", "dist"]);

type Rule =
	| "getSession-call"
	| "session-user"
	| "app_metadata"
	| "removed-helper";

interface Violation {
	readonly location: string;
	readonly rule: Rule;
	readonly code: string;
}

const listSourceFiles = (directory: string): string[] =>
	readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const fullPath = path.join(directory, entry.name);
		if (entry.isDirectory()) {
			return SKIPPED_DIRECTORIES.has(entry.name)
				? []
				: listSourceFiles(fullPath);
		}
		const isSource = /\.tsx?$/.test(entry.name);
		const isExcluded = /\.(test|spec)\.tsx?$|\.d\.ts$/.test(entry.name);
		return isSource && !isExcluded ? [fullPath] : [];
	});

const isUseClientModule = (sourceFile: ts.SourceFile): boolean => {
	const [first] = sourceFile.statements;
	return (
		first !== undefined &&
		ts.isExpressionStatement(first) &&
		ts.isStringLiteral(first.expression) &&
		first.expression.text === "use client"
	);
};

/** `session`, `session?.`, `data.session`, `currentSession`, ... */
const isSessionExpression = (
	node: ts.Expression,
	sourceFile: ts.SourceFile,
): boolean => /session$/i.test(node.getText(sourceFile).replace(/[\s?!]/g, ""));

const findViolations = (fileName: string, sourceText: string): Violation[] => {
	const sourceFile = ts.createSourceFile(
		fileName,
		sourceText,
		ts.ScriptTarget.Latest,
		true,
		fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
	);
	if (isUseClientModule(sourceFile)) {
		return [];
	}

	const violations: Violation[] = [];
	const report = (node: ts.Node, rule: Rule) => {
		const { line } = sourceFile.getLineAndCharacterOfPosition(
			node.getStart(sourceFile),
		);
		violations.push({
			location: `${fileName}:${line + 1}`,
			rule,
			code: node.getText(sourceFile),
		});
	};

	const visit = (node: ts.Node): void => {
		if (
			ts.isCallExpression(node) &&
			ts.isPropertyAccessExpression(node.expression) &&
			node.expression.name.text === "getSession"
		) {
			report(node, "getSession-call");
		}
		if (
			ts.isPropertyAccessExpression(node) &&
			node.name.text === "user" &&
			isSessionExpression(node.expression, sourceFile)
		) {
			report(node, "session-user");
		}
		if (
			ts.isElementAccessExpression(node) &&
			ts.isStringLiteralLike(node.argumentExpression) &&
			node.argumentExpression.text === "user" &&
			isSessionExpression(node.expression, sourceFile)
		) {
			report(node, "session-user");
		}
		if (
			ts.isVariableDeclaration(node) &&
			ts.isObjectBindingPattern(node.name) &&
			node.initializer !== undefined &&
			isSessionExpression(node.initializer, sourceFile) &&
			node.name.elements.some(
				(element) =>
					(element.propertyName ?? element.name).getText(sourceFile) === "user",
			)
		) {
			report(node, "session-user");
		}
		if (ts.isIdentifier(node) && node.text === "app_metadata") {
			report(node, "app_metadata");
		}
		if (ts.isIdentifier(node) && node.text === "getWorkspaceIdFromSession") {
			report(node, "removed-helper");
		}
		ts.forEachChild(node, visit);
	};
	visit(sourceFile);
	return violations;
};

const rulesOf = (violations: readonly Violation[]) =>
	[...new Set(violations.map((violation) => violation.rule))].sort();

describe("@repo/auth server identity guard (BORD-1119)", () => {
	const sourceFiles = listSourceFiles(PACKAGE_ROOT).map((file) =>
		path.relative(PACKAGE_ROOT, file),
	);

	it("scans the server entry points", () => {
		expect(sourceFiles).toEqual(
			expect.arrayContaining(["server.ts", "proxy.ts", "keys.ts"]),
		);
	});

	it("flags identity taken from the cookie session (detector self-test)", () => {
		const preFixAuth = [
			"const [{ data: { user } }, { data: { session } }] = await Promise.all([",
			"\tsupabase.auth.getUser(),",
			"\tsupabase.auth.getSession(),",
			"]);",
			"const userId = user?.id ?? session?.user.id ?? null;",
			"const workspaceId = session?.user?.app_metadata?.workspace_id;",
			"const { user: cookieUser } = data.session;",
			'const sameUser = session["user"];',
			"export async function getWorkspaceIdFromSession() {}",
		].join("\n");

		expect(rulesOf(findViolations("fixture.ts", preFixAuth))).toEqual([
			"app_metadata",
			"getSession-call",
			"removed-helper",
			"session-user",
		]);
	});

	it("does not flag verified identity or browser-only modules (detector self-test)", () => {
		const verified = [
			"const { data, error } = await supabase.auth.getUser();",
			"const userId = error ? null : (data.user?.id ?? null);",
		].join("\n");
		const browserOnly = [
			'"use client";',
			"const { data } = await supabase.auth.getSession();",
			"const id = data.session?.user.id;",
		].join("\n");

		expect(findViolations("verified.ts", verified)).toEqual([]);
		expect(findViolations("browser.tsx", browserOnly)).toEqual([]);
	});

	it("server code never reads identity from the cookie session", () => {
		const violations = sourceFiles.flatMap((file) =>
			findViolations(file, readFileSync(path.join(PACKAGE_ROOT, file), "utf8")),
		);

		expect(violations).toEqual([]);
	});
});
