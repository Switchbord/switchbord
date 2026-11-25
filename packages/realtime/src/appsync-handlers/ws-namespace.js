/**
 * BORD-1111 (A6) RT-5a: APPSYNC_JS code for the `ws` channel namespace of the
 * `sb12-events` Event API (impl/adr/rt.md §4.5, defence in depth). Terraform
 * (RT-5b) passes this file as the namespace `code_handlers`.
 *
 * onSubscribe runs after the Lambda authorizer allowed the subscribe request.
 * It rejects unless the authorizer's handlerContext names exactly the channel
 * being subscribed. A wildcard path, another workspace's channel or a missing
 * identity is unauthorized. There is no onPublish handler: the default one
 * forwards events, and publishing in this namespace is AWS_IAM only.
 *
 * Written in the APPSYNC_JS subset: no exceptions, no loops, no regular
 * expressions, no Node APIs. Unit test: ws-namespace.test.ts.
 */
import { util } from "@aws-appsync/utils";

export function onSubscribe(ctx) {
	const ch = ctx.identity?.handlerContext?.ch;
	const path = ctx.info?.channel?.path;
	if (
		typeof ch !== "string" ||
		typeof path !== "string" ||
		ch === "" ||
		ch !== path ||
		path.indexOf("*") !== -1
	) {
		util.unauthorized();
	}
}
