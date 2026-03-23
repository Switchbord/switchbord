import { handleEmarsysWebhook } from "@/lib/emarsys-webhook";

export const POST = async (request: Request) => handleEmarsysWebhook(request);
