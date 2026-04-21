"use client";

import type { JourneyNodeType } from "@repo/domain";
import type { NodeTypes } from "@xyflow/react";
import { ConditionNode } from "./condition-node";
import { EndNode } from "./end-node";
import { HandoffNode } from "./handoff-node";
import { SendFlowNode } from "./send-flow-node";
import { SendInteractiveNode } from "./send-interactive-node";
import { SendTemplateNode } from "./send-template-node";
import { SetAttributeNode } from "./set-attribute-node";
import { TagNode } from "./tag-node";
import { TriggerNode } from "./trigger-node";
import { WaitForReplyNode } from "./wait-for-reply-node";
import { WaitNode } from "./wait-node";

export const journeyNodeTypes: NodeTypes & Record<JourneyNodeType, unknown> = {
	trigger: TriggerNode,
	condition: ConditionNode,
	wait: WaitNode,
	send_template: SendTemplateNode,
	send_flow: SendFlowNode,
	send_interactive: SendInteractiveNode,
	wait_for_reply: WaitForReplyNode,
	tag: TagNode,
	set_attribute: SetAttributeNode,
	handoff: HandoffNode,
	end: EndNode,
} as NodeTypes & Record<JourneyNodeType, unknown>;
