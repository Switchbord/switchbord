import {
	initializeSentry,
	onRouterTransitionStart,
} from "@repo/observability/client";

initializeSentry();

export { onRouterTransitionStart };
