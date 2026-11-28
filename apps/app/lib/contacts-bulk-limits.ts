/**
 * Most contact ids one POST /api/contacts/bulk request may name (tag, segment,
 * delete, export of a selection). The contacts page cannot select more: it
 * lists 200 contacts, and "Select all matching" gets its ids from
 * /api/contacts/ids, which PostgREST caps at max_rows (1000). Shared by the
 * route (400 beyond it) and the page (says so before sending).
 */
export const BULK_CONTACT_IDS_MAX = 1_000;
