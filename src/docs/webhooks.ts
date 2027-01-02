/**
 * Webhook delivery and API examples.
 *
 * Sends registration notifications to configured webhook URLs
 * with listing and attendee details. Includes example payloads
 * for the public JSON API.
 *
 * @module
 */

export * from "#shared/admin-api-example/public-listing.ts";
export {
  logAndNotifyRegistration,
  sendRegistrationWebhooks,
  sendWebhook,
} from "#shared/webhook/delivery.ts";
export * from "#shared/webhook/example.ts";
export {
  buildWebhookPayload,
  type RegistrationEntry,
  type WebhookAttendee,
  type WebhookListing,
  type WebhookPayload,
  type WebhookTicket,
} from "#shared/webhook/index.ts";
