import ts from "typescript";

// BORD-1085 (review N1): prove, from the TypeScript/JavaScript AST, which Supabase client
// every call to a protected RPC uses. A call site passes only when its client provably comes
// from the service-role factory: createAdminClient(), or createClient(url, <service-role key>).
// The check follows locals, destructuring and property paths (`const { admin } = input`,
// `{ admin: createAdminClient() }`), `.rpc.bind(client)`, casts, local wrapper helpers and,
// for function parameters, every caller of the enclosing function across the repo.
// Anything it cannot prove (browser/user-scoped factories, the anon key, unknown wrappers,
// unrecognised call shapes, functions only referenced indirectly) is a violation.

export interface SourceInput {
	readonly path: string;
	readonly text: string;
}

export interface RpcCallSite {
	readonly path: string;
	readonly line: number;
	readonly rpc: string;
	readonly admin: boolean;
	readonly reason: string;
}

interface Parsed {
	readonly path: string;
	readonly text: string;
	readonly sf: ts.SourceFile;
}

interface Proof {
	readonly admin: boolean;
	readonly reason: string;
}

type Path = readonly string[];

const SERVICE_KEY = /SERVICE_ROLE|SECRET_KEY|resolveSupabaseServerKey/;
const MAX_DEPTH = 16;

const scriptKind = (path: string) =>
	path.endsWith(".tsx")
		? ts.ScriptKind.TSX
		: path.endsWith(".jsx")
			? ts.ScriptKind.JSX
			: /\.[cm]?js$/.test(path)
				? ts.ScriptKind.JS
				: ts.ScriptKind.TS;

const unwrap = (node: ts.Expression): ts.Expression => {
	let e = node;
	while (
		ts.isParenthesizedExpression(e) ||
		ts.isAsExpression(e) ||
		ts.isNonNullExpression(e) ||
		ts.isTypeAssertionExpression(e) ||
		ts.isSatisfiesExpression(e) ||
		ts.isAwaitExpression(e)
	) {
		e = e.expression;
	}
	return e;
};

const walk = (node: ts.Node, visit: (n: ts.Node) => void) => {
	visit(node);
	node.forEachChild((child) => walk(child, visit));
};

const isFunctionLike = (n: ts.Node): n is ts.SignatureDeclaration =>
	ts.isFunctionDeclaration(n) ||
	ts.isFunctionExpression(n) ||
	ts.isArrowFunction(n) ||
	ts.isMethodDeclaration(n);

const literalText = (node: ts.Node | undefined) =>
	node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
		? node.text
		: undefined;

const propertyName = (name: ts.Node | undefined) =>
	name && (ts.isIdentifier(name) || ts.isStringLiteral(name))
		? name.text
		: undefined;

const fail = (reason: string): Proof => ({ admin: false, reason });

// the VariableDeclaration or Parameter that owns a (possibly destructured) binding
const owningDeclaration = (n: ts.Node): ts.Node | undefined => {
	let cur: ts.Node | undefined = n;
	while (cur && ts.isBindingElement(cur)) cur = cur.parent?.parent;
	return cur && (ts.isVariableDeclaration(cur) || ts.isParameter(cur))
		? cur
		: undefined;
};

export const createProvenanceChecker = (sources: readonly SourceInput[]) => {
	const cache = new Map<string, Parsed>();
	const parse = (source: SourceInput): Parsed => {
		const hit = cache.get(source.path);
		if (hit) return hit;
		const parsed = {
			...source,
			sf: ts.createSourceFile(
				source.path,
				source.text,
				ts.ScriptTarget.Latest,
				true,
				scriptKind(source.path),
			),
		};
		cache.set(source.path, parsed);
		return parsed;
	};

	const lineOf = (file: Parsed, node: ts.Node) =>
		file.sf.getLineAndCharacterOfPosition(node.getStart(file.sf)).line + 1;

	// innermost variable / parameter / binding / function declaration of `id` in scope
	const resolve = (id: ts.Identifier, file: Parsed): ts.Node | undefined => {
		let best: ts.Node | undefined;
		let bestSize = Number.POSITIVE_INFINITY;
		walk(file.sf, (n) => {
			if (
				!(
					ts.isVariableDeclaration(n) ||
					ts.isParameter(n) ||
					ts.isBindingElement(n) ||
					ts.isFunctionDeclaration(n)
				) ||
				!n.name ||
				!ts.isIdentifier(n.name) ||
				n.name.text !== id.text
			) {
				return;
			}
			const owner = ts.isFunctionDeclaration(n) ? n : owningDeclaration(n);
			if (!owner) return;
			let scope: ts.Node | undefined = owner.parent;
			while (
				scope &&
				!ts.isBlock(scope) &&
				!ts.isSourceFile(scope) &&
				!(ts.isParameter(owner) && isFunctionLike(scope))
			) {
				scope = scope.parent;
			}
			if (!scope || id.pos < scope.pos || id.end > scope.end) return;
			const size = scope.end - scope.pos;
			if (size < bestSize) {
				best = n;
				bestSize = size;
			}
		});
		return best;
	};

	const functionName = (fn: ts.Node): string | undefined => {
		if (ts.isFunctionDeclaration(fn) && fn.name) return fn.name.text;
		if (
			(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) &&
			ts.isVariableDeclaration(fn.parent) &&
			ts.isIdentifier(fn.parent.name)
		) {
			return fn.parent.name.text;
		}
		return undefined;
	};

	// export { fn as alias } and `const alias = fn;` both make `alias(...)` a call of fn
	const aliasesOf = (name: string): string[] => {
		const names = new Set([name]);
		let grew = true;
		while (grew) {
			grew = false;
			for (const source of sources) {
				if (![...names].some((n) => source.text.includes(n))) continue;
				walk(parse(source).sf, (n) => {
					let alias: string | undefined;
					if (
						ts.isExportSpecifier(n) &&
						n.propertyName &&
						names.has(n.propertyName.getText())
					) {
						alias = n.name.text;
					} else if (
						ts.isVariableDeclaration(n) &&
						ts.isIdentifier(n.name) &&
						n.initializer &&
						ts.isIdentifier(n.initializer) &&
						names.has(n.initializer.text)
					) {
						alias = n.name.text;
					}
					if (alias && !names.has(alias)) {
						names.add(alias);
						grew = true;
					}
				});
			}
		}
		return [...names];
	};

	// any use other than its own declaration, an alias, an import/export specifier or a call
	const isUsedIndirectly = (names: readonly string[]): boolean => {
		let used = false;
		for (const source of sources) {
			if (used || !names.some((n) => source.text.includes(n))) continue;
			walk(parse(source).sf, (n) => {
				if (used || !ts.isIdentifier(n) || !names.includes(n.text)) return;
				const p = n.parent;
				const declarationOrSpecifier =
					((ts.isVariableDeclaration(p) || ts.isFunctionDeclaration(p)) &&
						p.name === n) ||
					(ts.isVariableDeclaration(p) && p.initializer === n) ||
					ts.isExportSpecifier(p) ||
					ts.isImportSpecifier(p) ||
					ts.isImportClause(p);
				const directCall =
					(ts.isCallExpression(p) && p.expression === n) ||
					(ts.isPropertyAccessExpression(p) &&
						p.name === n &&
						ts.isCallExpression(p.parent) &&
						p.parent.expression === p);
				if (!declarationOrSpecifier && !directCall) used = true;
			});
		}
		return used;
	};

	const prove = (
		expr: ts.Expression,
		file: Parsed,
		depth: number,
		path: Path = [],
	): Proof => {
		if (depth > MAX_DEPTH) return fail("too deep to prove");
		const e = unwrap(expr);
		if (path.length > 0 && ts.isObjectLiteralExpression(e)) {
			for (const prop of e.properties) {
				if (
					ts.isPropertyAssignment(prop) &&
					propertyName(prop.name) === path[0]
				) {
					return prove(prop.initializer, file, depth + 1, path.slice(1));
				}
				if (
					ts.isShorthandPropertyAssignment(prop) &&
					prop.name.text === path[0]
				) {
					return prove(prop.name, file, depth + 1, path.slice(1));
				}
			}
			return fail(`object literal without "${path[0]}"`);
		}
		if (ts.isPropertyAccessExpression(e)) {
			return prove(e.expression, file, depth + 1, [e.name.text, ...path]);
		}
		if (ts.isCallExpression(e) && path.length === 0) {
			const callee = unwrap(e.expression);
			if (ts.isIdentifier(callee)) {
				if (callee.text === "createAdminClient") {
					return { admin: true, reason: "createAdminClient()" };
				}
				if (callee.text === "createClient") {
					const key = e.arguments[1]?.getText(file.sf) ?? "";
					return SERVICE_KEY.test(key)
						? { admin: true, reason: `createClient(…, ${key})` }
						: fail(`createClient(…, ${key || "?"})`);
				}
				const helper = resolve(callee, file);
				const helperFn =
					helper && ts.isVariableDeclaration(helper)
						? helper.initializer
						: helper;
				if (helperFn && isFunctionLike(helperFn) && e.arguments[0]) {
					const inner = prove(e.arguments[0], file, depth + 1);
					return { ...inner, reason: `${callee.text}(${inner.reason})` };
				}
			}
			return fail(`client from ${callee.getText(file.sf)}()`);
		}
		if (ts.isIdentifier(e)) {
			const decl = resolve(e, file);
			if (!decl) return fail(`unresolved ${e.text}`);
			if (ts.isBindingElement(decl)) {
				const owner = owningDeclaration(decl);
				const prop = propertyName(decl.propertyName) ?? e.text;
				if (
					owner &&
					decl.parent &&
					ts.isObjectBindingPattern(decl.parent) &&
					decl.parent.parent === owner
				) {
					if (ts.isVariableDeclaration(owner) && owner.initializer) {
						return prove(owner.initializer, file, depth + 1, [prop, ...path]);
					}
					if (ts.isParameter(owner))
						return proveCallers(owner, depth + 1, [prop, ...path]);
				}
				return fail(`unsupported destructuring of ${e.text}`);
			}
			if (ts.isVariableDeclaration(decl)) {
				if (!decl.initializer) return fail(`${e.text} uninitialised`);
				const init = unwrap(decl.initializer);
				if (
					path.length === 0 &&
					ts.isCallExpression(init) &&
					ts.isPropertyAccessExpression(init.expression) &&
					init.expression.name.text === "bind"
				) {
					const target = unwrap(init.expression.expression);
					if (
						ts.isPropertyAccessExpression(target) &&
						target.name.text === "rpc"
					) {
						return prove(target.expression, file, depth + 1);
					}
				}
				if (
					path.length === 0 &&
					ts.isPropertyAccessExpression(init) &&
					init.name.text === "rpc"
				) {
					return prove(init.expression, file, depth + 1);
				}
				return prove(init, file, depth + 1, path);
			}
			if (ts.isParameter(decl)) return proveCallers(decl, depth + 1, path);
			return fail(`${e.text} is not a client value`);
		}
		return fail(`unsupported client expression ${e.getText(file.sf)}`);
	};

	// a client parameter is admin only if every caller of the function passes an admin client
	const proveCallers = (
		param: ts.ParameterDeclaration,
		depth: number,
		path: Path,
	): Proof => {
		const fn = param.parent;
		const name = functionName(fn);
		if (!name) return fail("client parameter of an anonymous function");
		const index = fn.parameters.indexOf(param);
		const names = aliasesOf(name);
		const proofs: Proof[] = [];
		for (const source of sources) {
			if (!names.some((n) => source.text.includes(n))) continue;
			const caller = parse(source);
			walk(caller.sf, (n) => {
				if (!ts.isCallExpression(n)) return;
				const callee = unwrap(n.expression);
				const calleeName = ts.isIdentifier(callee)
					? callee.text
					: ts.isPropertyAccessExpression(callee)
						? callee.name.text
						: undefined;
				if (!calleeName || !names.includes(calleeName)) return;
				const arg = n.arguments[index];
				const proof = arg
					? prove(arg, caller, depth + 1, path)
					: fail("client argument missing");
				proofs.push({
					admin: proof.admin,
					reason: `${name}() at ${caller.path}:${lineOf(caller, n)} ← ${proof.reason}`,
				});
			});
		}
		if (proofs.length === 0) {
			return isUsedIndirectly(names)
				? fail(`${name}() is passed around but never called directly`)
				: { admin: true, reason: `${name}() has no callers` };
		}
		const bad = proofs.find((p) => !p.admin);
		return (
			bad ?? { admin: true, reason: proofs.map((p) => p.reason).join("; ") }
		);
	};

	const findRpcCallSites = (rpcNames: readonly string[]): RpcCallSite[] => {
		const sites: RpcCallSite[] = [];
		for (const source of sources) {
			if (!rpcNames.some((name) => source.text.includes(name))) continue;
			const file = parse(source);
			walk(file.sf, (n) => {
				if (!ts.isCallExpression(n)) return;
				const rpc = literalText(n.arguments[0]);
				if (!rpc || !rpcNames.includes(rpc)) return;
				const callee = unwrap(n.expression);
				let proof: Proof;
				if (
					ts.isPropertyAccessExpression(callee) &&
					callee.name.text === "rpc"
				) {
					proof = prove(callee.expression, file, 0);
				} else if (ts.isIdentifier(callee)) {
					proof = prove(callee, file, 0);
				} else {
					proof = fail(`unrecognised call shape ${callee.getText(file.sf)}(…)`);
				}
				sites.push({ path: source.path, line: lineOf(file, n), rpc, ...proof });
			});
		}
		return sites;
	};

	return { findRpcCallSites };
};
