// Switchbord PostgREST bridge: request prefilter (BORD-1108, ADR data §3.1, D3 + D6).
//
// verdict(r) decides, before PostgREST sees a /rest/v1/ request, whether nginx answers it
// itself. Pure checks: no I/O, no secret. PostgREST still verifies the HS256 signature,
// exp/nbf/iat and aud of every request let through; this filter adds what PostgREST v14 does
// not enforce:
//   * aud must name the bridge (PostgREST accepts a token WITHOUT aud even when jwt-aud is
//     set: docs v14 references/auth.rst "aud validation");
//   * exp must be present (PostgREST accepts tokens that never expire);
//   * role must be anon, authenticated or service_role (PostgREST lets a token switch to the
//     login role itself, because a role can always SET ROLE to itself);
//   * safeupdate emulation: Aurora has no pg-safeupdate, so a DELETE or PATCH whose query has
//     no top-level filter gets the answer Supabase's authenticator gives (safeupdate is
//     preloaded there). /rest/v1/rpc/* is exempt, as on Supabase.
// Token problems PostgREST also detects (no token, alg, aud mismatch, expiry, shape) get
// PostgREST's own status, body, WWW-Authenticate and Proxy-Status, measured on v14.18.
// Every branch fails closed: an exception while reading the token rejects it, an exception
// while reading the query string blocks the write.

const AUDIENCE = "sb12-bridge";
const ALLOWED_ROLES = ["anon", "authenticated", "service_role"];
// PostgREST allows 30 s of clock skew on exp; the same rule keeps expired tokens answered
// with 401 before any 400.
const CLOCK_SKEW_SECONDS = 30;
// Query parameters that never add a WHERE clause to the statement (PostgREST v14
// ApiRequest/QueryParams: select, columns, on_conflict and the modifiers order, limit,
// offset; limited updates/deletes were removed in v13). Measured on the T1 harness: an
// unfiltered DELETE with only these parameters hits safeupdate on Supabase.
const NON_FILTER_PARAMS = [
	"select",
	"columns",
	"on_conflict",
	"order",
	"limit",
	"offset",
];

const PASS = { reason: "" };

function pgrstError(code, message, details) {
	// PostgREST's key order and null fields.
	return JSON.stringify({
		code: code,
		details: details === undefined ? null : details,
		hint: null,
		message: message,
	});
}

function tokenError(reason, code, message, details) {
	const www =
		code === "PGRST302"
			? "Bearer"
			: `Bearer error="invalid_token", error_description="${message}"`;
	return {
		reason: reason,
		status: 401,
		body: pgrstError(code, message, details),
		www: www,
		proxyStatus: `PostgREST; error=${code}`,
	};
}

// PostgREST keeps the first of two equal member names, JSON.parse the last: a token that
// repeats a claim ("role" twice) would be checked on one value and used with the other.
// Any object that repeats a name, at any depth, is refused. Called on text JSON.parse
// accepted, so a plain scan finds every member name; escapes are decoded ("r\u006fle" is
// "role"), and the "#" prefix keeps names such as __proto__ ordinary keys.
function hasDuplicateMember(text) {
	// One table of member names per open object, null for an open array.
	const open = [];
	let expectName = false;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (ch === '"') {
			let j = i + 1;
			while (j < text.length && text[j] !== '"') {
				j += text[j] === "\\" ? 2 : 1;
			}
			if (expectName) {
				const seen = open[open.length - 1];
				const key = `#${JSON.parse(text.slice(i, j + 1))}`;
				if (seen[key] === true) {
					return true;
				}
				seen[key] = true;
				expectName = false;
			}
			i = j;
		} else if (ch === "{") {
			open.push({});
			expectName = true;
		} else if (ch === "[") {
			open.push(null);
			expectName = false;
		} else if (ch === "}" || ch === "]") {
			open.pop();
			expectName = false;
		} else if (ch === ",") {
			expectName = open.length > 0 && open[open.length - 1] !== null;
		}
	}
	return false;
}

function decodeJsonSegment(segment) {
	if (!/^[A-Za-z0-9_-]+$/.test(segment)) {
		throw new Error("not base64url");
	}
	const text = Buffer.from(segment, "base64url").toString();
	const value = JSON.parse(text);
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("not a JSON object");
	}
	if (hasDuplicateMember(text)) {
		throw new Error("duplicate member name");
	}
	return value;
}

function tokenVerdict(r) {
	const header = r.headersIn.Authorization;
	// Like PostgREST: no header, or a scheme other than Bearer, means no token.
	const match =
		header === undefined ? null : /^Bearer(?: +(.*))?$/i.exec(header);
	if (match === null) {
		return tokenError(
			"jwt_missing",
			"PGRST302",
			"Anonymous access is disabled",
		);
	}
	const token = (match[1] || "").trim();
	if (token === "") {
		return tokenError(
			"jwt_empty",
			"PGRST301",
			"Empty JWT is sent in Authorization header",
		);
	}
	const parts = token.split(".");
	if (parts.length !== 3) {
		return tokenError(
			"jwt_parts",
			"PGRST301",
			`Expected 3 parts in JWT; got ${parts.length}`,
		);
	}
	const head = decodeJsonSegment(parts[0]);
	const claims = decodeJsonSegment(parts[1]);
	if (head.alg === "none") {
		return tokenError(
			"jwt_alg",
			"PGRST301",
			"Wrong or unsupported encoding algorithm",
			"JWT is unsecured but expected 'alg' was not 'none'",
		);
	}
	if (head.alg !== "HS256") {
		return tokenError(
			"jwt_alg",
			"PGRST301",
			"No suitable key or wrong key type",
			"No suitable key was found to decode the JWT",
		);
	}
	if (parts[2] === "") {
		return tokenError(
			"jwt_signature",
			"PGRST301",
			"No suitable key or wrong key type",
			"None of the keys was able to decode the JWT",
		);
	}
	if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) {
		return tokenError(
			"jwt_exp",
			"PGRST303",
			"JWT claims validation failed",
			"The bridge requires an exp claim",
		);
	}
	if (claims.exp + CLOCK_SKEW_SECONDS < Date.now() / 1000) {
		return tokenError("jwt_expired", "PGRST303", "JWT expired");
	}
	const aud = claims.aud;
	if (
		!(aud === AUDIENCE || (Array.isArray(aud) && aud.indexOf(AUDIENCE) !== -1))
	) {
		return tokenError("jwt_aud", "PGRST303", "JWT not in audience");
	}
	if (claims.role === undefined) {
		// PostgREST falls back to the anonymous role, which the bridge does not have.
		return tokenError(
			"jwt_missing",
			"PGRST302",
			"Anonymous access is disabled",
		);
	}
	if (
		typeof claims.role !== "string" ||
		ALLOWED_ROLES.indexOf(claims.role) === -1
	) {
		return tokenError(
			"jwt_role",
			"PGRST303",
			"JWT claims validation failed",
			"The bridge accepts the roles anon, authenticated and service_role",
		);
	}
	return PASS;
}

function decodeQueryComponent(text) {
	return decodeURIComponent(text.replace(/\+/g, " "));
}

// True when PostgREST would build a WHERE clause from the raw query string, measured against
// safeupdate on the T1 harness (test/bridge_parity.py, safeupdate oracle):
//   * a parameter without "=" is ignored by PostgREST: not a filter;
//   * any other key that is not a modifier is a filter, also with an empty key or value
//     (PostgREST then answers PGRST100 itself, before any SQL);
//   * a dotted key is an embedded filter or modifier (`team.name`, `team.order`) and does not
//     filter the written rows, except a logic tree (`or`, `and`, `not.or`, `team.or`, ...),
//     which PostgREST adds to the statement's WHERE clause.
function hasTopLevelFilter(args) {
	if (!args) {
		return false;
	}
	// PostgREST reads the query string with http-types parseQuery, which separates
	// parameters on both "&" and ";" ("a;select=id" is two parameters and no filter;
	// "select=id;id=eq.1" has one). As in PostgREST, only a parameter with a value counts.
	const pairs = args.split(/[&;]/);
	for (let i = 0; i < pairs.length; i++) {
		const eq = pairs[i].indexOf("=");
		if (eq === -1) {
			continue;
		}
		const key = decodeQueryComponent(pairs[i].slice(0, eq));
		if (NON_FILTER_PARAMS.indexOf(key) !== -1) {
			continue;
		}
		if (key.indexOf(".") === -1) {
			return true;
		}
		const last = key.slice(key.lastIndexOf(".") + 1);
		if (last === "or" || last === "and") {
			return true;
		}
	}
	return false;
}

function safeupdateError(r) {
	const statement = r.method === "DELETE" ? "DELETE" : "UPDATE";
	return {
		reason: r.method === "DELETE" ? "safeupdate_delete" : "safeupdate_update",
		status: 400,
		body: pgrstError("21000", `${statement} requires a WHERE clause`),
		www: "",
		proxyStatus: "PostgREST; error=21000",
	};
}

function writeVerdict(r) {
	if (r.method !== "DELETE" && r.method !== "PATCH") {
		return PASS;
	}
	if (
		r.uri.indexOf("/rest/v1/rpc/") === 0 ||
		hasTopLevelFilter(r.variables.args)
	) {
		return PASS;
	}
	return safeupdateError(r);
}

// nginx merges "//", resolves "/./" and "/../" and decodes %2F before the filter and the
// proxy; PostgREST given such a raw path answers 404 PGRST125 (no SQL). Same answer here.
// nginx also ends $uri and $args at a raw "#" and never forwards what follows, while PostgREST
// reads "#" as data ("?tag=eq.a#&id=eq.1" would run as "?tag=eq.a"): refused the same way.
function rawPathIsCanonical(r) {
	try {
		const raw = r.variables.request_uri;
		if (raw.indexOf("#") !== -1) {
			return false;
		}
		return decodeURIComponent(raw.split("?")[0]) === r.uri;
	} catch (_e) {
		return false;
	}
}

function verdict(r) {
	if (r.uri.indexOf("/rest/v1/") !== 0) {
		return PASS;
	}
	let v;
	try {
		v = tokenVerdict(r);
	} catch (_e) {
		v = tokenError(
			"jwt_malformed",
			"PGRST301",
			"JWT cryptographic operation failed",
		);
	}
	if (v.reason !== "") {
		return v;
	}
	if (!rawPathIsCanonical(r)) {
		return {
			reason: "invalid_path",
			status: 404,
			body: pgrstError("PGRST125", "Invalid path specified in request URL"),
			www: "",
			proxyStatus: "PostgREST; error=PGRST125",
		};
	}
	try {
		return writeVerdict(r);
	} catch (_e) {
		return safeupdateError(r);
	}
}

// js_set handlers (cheap; recomputed per variable).
function reject(r) {
	return verdict(r).reason;
}

function rejectStatusClass(r) {
	const v = verdict(r);
	return v.reason === "" ? "" : String(v.status);
}

function rejectBody(r) {
	return verdict(r).body || "";
}

function rejectWwwAuthenticate(r) {
	return verdict(r).www || "";
}

function rejectProxyStatus(r) {
	return verdict(r).proxyStatus || "";
}

export default {
	reject: reject,
	rejectStatusClass: rejectStatusClass,
	rejectBody: rejectBody,
	rejectWwwAuthenticate: rejectWwwAuthenticate,
	rejectProxyStatus: rejectProxyStatus,
	hasTopLevelFilter: hasTopLevelFilter,
};
