"use client";

import type { JourneyNodeType } from "@repo/domain";
import type { NodeTypes } from "@xyflow/react";
import { ConditionNode } from "./condition-node";
import { EndNode } from "./end-node";
import { HandoffNode } from "./handoff-node";
import { SendFlowNode } from "./send-flow-node";
import { SendTemplateNode } from "./send-template-node";
import { SetAttributeNode } from "./set-attribute-node";
import { TagNode } from "./tag-node";
import { TriggerNode } from "./trigger-node";
import { WaitNode } from "./wait-node";

export const journeyNodeTypes: NodeTypes & Record<JourneyNodeType, unknown> = {
	trigger: TriggerNode,
	condition: ConditionNode,
	wait: WaitNode,
	send_template: SendTemplateNode,
	send_flow: SendFlowNode,
	tag: TagNode,
	set_attribute: SetAttributeNode,
	handoff: HandoffNode,
	end: EndNode,
} as NodeTypes & Record<JourneyNodeType, unknown>;
