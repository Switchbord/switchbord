import { createAdminClient } from "./src/index.ts";
import {
  completeOutboxJobInSupabase,
  executeOutboxJobInSupabase,
} from "./src/adapters/outbox.ts";

const WS = "bd30c663-ab2a-4d2c-962e-8ee59d79f427";
const CHANNEL = "0738f226-c386-4fda-b39c-d13188310fc8";
const CAMPAIGN_ID = "b9cf12e1-3b96-41e1-a4b7-21b9eb446336";
const CAMPAIGN_NAME = "Reengage REHOT6 — R1a concierge personalized";
const TEMPLATE_ID = "103995cd-0474-4fd1-b880-6afc6afdfe0e";
const TEMPLATE_VERSION_ID = "1136881a-2e40-48fe-b715-6d6cc5970d99";
const TEMPLATE_NAME = "gbv_reengage1_a_v1";
const TEMPLATE_LOCALE = "it";
const IMAGE_MEDIA_ID = "1533284224889833";
const PHONE_E164_MASKED = "+393****9494";
const WA_ID = "393278219494";
const FIRST_NAME = "Andrea";
const AGENT_NAME = "Francesca";

const renderedBody = `Buongiorno ${FIRST_NAME}, sono ${AGENT_NAME} di GB Viaggi. 🌊\n\nLa ricontatto con piacere perché ha già viaggiato con noi in passato. In questi giorni i posti nelle strutture più amate dalle famiglie stanno andando veloci, ma stiamo gestendo le ultime disponibilità per i nostri clienti storici.\n\nPer non farle perdere tempo online, se sta già pensando all'estate posso cercare io 2-3 opzioni adatte a lei e inviargliele qui senza impegno. Le fa piacere riceverle?`;

const templateComponents = [
  {
    type: "header",
    parameters: [{ type: "image", image: { id: IMAGE_MEDIA_ID } }],
  },
  {
    type: "body",
    parameters: [
      { type: "text", text: FIRST_NAME },
      { type: "text", text: AGENT_NAME },
    ],
  },
] as const;

type DbResult<T> = { data: T; error: null | { message: string } };
const expectOk = <T>(label: string, result: DbResult<T>) => {
  if (result.error) throw new Error(`${label}: ${result.error.message}`);
  return result.data;
};

async function main() {
  const admin = createAdminClient();
  const now = new Date().toISOString();

  const channel = expectOk(
    "load channel",
    await (admin as any)
      .from("channels")
      .select("id, workspace_id, provider, waba_id, phone_number_id, is_active")
      .eq("workspace_id", WS)
      .eq("id", CHANNEL)
      .single(),
  ) as Record<string, any>;
  if (!channel.is_active) throw new Error("channel inactive");
  if (!channel.waba_id) throw new Error("channel missing waba_id");

  const template = expectOk(
    "load template",
    await (admin as any)
      .from("templates")
      .select("id, name, channel_id, locale, status, category")
      .eq("workspace_id", WS)
      .eq("id", TEMPLATE_ID)
      .single(),
  ) as Record<string, any>;
  if (template.status !== "approved") throw new Error(`template not approved: ${template.status}`);
  if (template.channel_id !== CHANNEL) throw new Error("template/channel mismatch");

  const version = expectOk(
    "load template version",
    await (admin as any)
      .from("template_versions")
      .select("id, template_id, status")
      .eq("workspace_id", WS)
      .eq("id", TEMPLATE_VERSION_ID)
      .single(),
  ) as Record<string, any>;
  if (version.template_id !== TEMPLATE_ID || version.status !== "approved") {
    throw new Error("template version mismatch or not approved");
  }

  const contactRows = expectOk(
    "upsert qa contact",
    await (admin as any)
      .from("contacts")
      .upsert(
        {
          workspace_id: WS,
          external_reference_id: "qa-andrea-3278219494",
          phone_e164: PHONE_E164_MASKED,
          wa_id: WA_ID,
          name: FIRST_NAME,
          locale: "it",
          subscriber_status: "subscribed",
          consent_state: "opted_in",
          metadata: {
            qaContact: true,
            qaPurpose: "august_campaign_sample",
            realPhoneLast4: "9494",
            updatedForQaAt: now,
          },
          updated_at: now,
        },
        { onConflict: "workspace_id,phone_e164", ignoreDuplicates: false },
      )
      .select("*"),
  ) as Array<Record<string, any>>;
  const contact = contactRows[0];
  if (!contact?.id) throw new Error("upsert qa contact returned no row");
  if (contact.wa_id !== WA_ID) throw new Error(`unexpected wa_id: ${contact.wa_id}`);

  const existingConversation = expectOk(
    "load qa conversation",
    await (admin as any)
      .from("conversations")
      .select("*")
      .eq("workspace_id", WS)
      .eq("channel_id", CHANNEL)
      .eq("contact_id", contact.id)
      .is("archived_at", null)
      .order("last_message_at", { ascending: false })
      .limit(1),
  ) as Array<Record<string, any>>;

  let conversation = existingConversation[0];
  if (!conversation) {
    conversation = expectOk(
      "insert qa conversation",
      await (admin as any)
        .from("conversations")
        .insert({
          workspace_id: WS,
          channel_id: CHANNEL,
          contact_id: contact.id,
          subject: "QA August campaign sample",
          queue: "general",
          status: "open",
          unread_count: 0,
          tags: ["qa", "campaign", "rehot6"],
          service_window_state: "template_only",
          service_window_closes_at: null,
          last_message_at: now,
          metadata: {
            qaConversation: true,
            qaPurpose: "august_campaign_sample",
            campaignId: CAMPAIGN_ID,
            campaignName: CAMPAIGN_NAME,
          },
          campaign_id: CAMPAIGN_ID,
        })
        .select("*")
        .single(),
    ) as Record<string, any>;
  }

  const clientMessageId = `qa:${CAMPAIGN_ID}:andrea:${Date.now()}`;
  const messagePayload = {
    body: renderedBody,
    sendMode: "template",
    templateName: TEMPLATE_NAME,
    templateLocale: TEMPLATE_LOCALE,
    templateVersionId: TEMPLATE_VERSION_ID,
    templateComponents,
    qaSample: true,
    qaSentTo: "Andrea",
    campaignId: CAMPAIGN_ID,
    campaignName: CAMPAIGN_NAME,
    templateId: TEMPLATE_ID,
    renderedBody,
  };

  const message = expectOk(
    "insert qa outbound message",
    await (admin as any)
      .from("messages")
      .insert({
        workspace_id: WS,
        conversation_id: conversation.id,
        channel_id: CHANNEL,
        contact_id: contact.id,
        client_message_id: clientMessageId,
        direction: "outbound",
        status: "queued",
        send_mode: "template",
        author_label: "Switchbord QA",
        body: renderedBody,
        template_name: TEMPLATE_NAME,
        template_version_id: TEMPLATE_VERSION_ID,
        payload: messagePayload,
      })
      .select("*")
      .single(),
  ) as Record<string, any>;

  await (admin as any)
    .from("conversations")
    .update({ last_message_at: now, updated_at: now })
    .eq("workspace_id", WS)
    .eq("id", conversation.id);
  await (admin as any)
    .from("contacts")
    .update({ last_outbound_at: now, updated_at: now })
    .eq("workspace_id", WS)
    .eq("id", contact.id);

  const dedupeKey = `${conversation.id}:${message.id}`;
  const job = expectOk(
    "insert qa message.dispatch job",
    await (admin as any)
      .from("outbox_jobs")
      .insert({
        workspace_id: WS,
        channel_id: CHANNEL,
        job_type: "message.dispatch",
        status: "running",
        priority: 40,
        scheduled_at: now,
        started_at: new Date().toISOString(),
        attempt_count: 1,
        max_attempts: 3,
        dedupe_key: dedupeKey,
        payload: {
          body: renderedBody,
          conversationId: conversation.id,
          messageId: message.id,
          sendMode: "template",
          templateName: TEMPLATE_NAME,
          templateLocale: TEMPLATE_LOCALE,
          templateVersionId: TEMPLATE_VERSION_ID,
          templateComponents,
          qaSample: true,
          campaignId: CAMPAIGN_ID,
          campaignName: CAMPAIGN_NAME,
        },
      })
      .select("*")
      .single(),
  ) as Record<string, any>;

  const execution = await executeOutboxJobInSupabase(admin, job.id);
  const completed = await completeOutboxJobInSupabase(admin, job.id);

  const finalMessage = expectOk(
    "load qa message final",
    await (admin as any)
      .from("messages")
      .select("id, status, provider_message_id, error_code, payload")
      .eq("workspace_id", WS)
      .eq("id", message.id)
      .single(),
  ) as Record<string, any>;
  const finalJob = expectOk(
    "load qa job final",
    await (admin as any)
      .from("outbox_jobs")
      .select("id, status, last_error, result")
      .eq("workspace_id", WS)
      .eq("id", job.id)
      .single(),
  ) as Record<string, any>;

  console.log(
    JSON.stringify(
      {
        ok: true,
        workspaceId: WS,
        campaignId: CAMPAIGN_ID,
        campaignName: CAMPAIGN_NAME,
        templateName: TEMPLATE_NAME,
        contactId: contact.id,
        conversationId: conversation.id,
        messageId: message.id,
        jobId: job.id,
        execution,
        completedJobStatus: completed?.status ?? null,
        finalMessage: {
          id: finalMessage.id,
          status: finalMessage.status,
          providerMessageId: finalMessage.provider_message_id,
          errorCode: finalMessage.error_code,
        },
        finalJob,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }, null, 2));
  process.exit(1);
});
