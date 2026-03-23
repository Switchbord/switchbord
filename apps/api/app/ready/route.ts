import { getRuntimeStatus } from "@repo/database";

export const GET = async () => Response.json(await getRuntimeStatus());
