import { cleanup, configure } from "@testing-library/react";
import { afterEach } from "vitest";

// Testing Library only unmounts rendered trees automatically when the test
// runner exposes a global `afterEach` (vitest `globals: true`). This config
// keeps globals off, so without this hook every render stayed mounted in
// `document.body` for the rest of its file: later tests queried (and passed
// on) DOM left by earlier ones, and each render made the next one slower.
afterEach(() => {
	cleanup();
});

// The default 1 s `findBy*` / `waitFor` budget is too tight for the heavier
// settings and inbox flows when the whole suite runs in parallel on a loaded
// machine. 3 s still fails well inside the 5 s per-test timeout.
configure({ asyncUtilTimeout: 3000 });
