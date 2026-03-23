import { getInboxSummary } from "@repo/database";

export const GET = async () => Response.json(await getInboxSummary());
