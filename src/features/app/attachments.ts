/**
 * Attachment download route — serves encrypted listing attachments from Bunny CDN.
 * GET /attachment/:id?a=attendeeId&exp=timestamp&sig=hmacSignature
 *
 * URLs are signed with HMAC and time-limited (1 hour) to prevent sharing.
 * Each download increments the attendee's attachment_downloads counter.
 */

import { activeBookingLineExistsPart } from "#db/attendees/queries.ts";
import { incrementAttachmentDownloads } from "#db/attendees/update.ts";
import { readWhenPresent } from "#db/fill-together.ts";
import { listingWithCountPart } from "#db/listings/records.ts";
import { notFoundResponse } from "#features/http/response.ts";
import { defineRoutes, type TypedRouteHandler } from "#features/http/router.ts";
import { getAttachmentMediaType } from "#shared/attachments/media-type.ts";
import { verifyAttachmentUrl } from "#shared/attachments/url.ts";
import {
  downloadImage,
  getBasename,
  isStorageEnabled,
  sanitizeBasename,
} from "#shared/storage/index.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";

/**
 * Sanitize an attachment name for use in the Content-Disposition header.
 * Strips characters that can be used for HTTP header injection or path traversal.
 */
const sanitizeAsciiFilename = (name: string): string =>
  sanitizeBasename(name, [/[^\x20-\x7E]/g, ""], [/[":;\\]/g, "_"]);

// attr-char per RFC 5987 §3.2.1 — alphanumerics plus a small set of safe punctuation
const isRfc5987AttrChar = (byte: number): boolean =>
  (byte >= 0x30 && byte <= 0x39) ||
  (byte >= 0x41 && byte <= 0x5a) ||
  (byte >= 0x61 && byte <= 0x7a) ||
  byte === 0x2d ||
  byte === 0x2e ||
  byte === 0x5f ||
  byte === 0x7e;

const encodeRfc5987Byte = (byte: number): string =>
  isRfc5987AttrChar(byte)
    ? String.fromCharCode(byte)
    : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;

/** RFC 5987-encode a filename for the filename* parameter (UTF-8 percent-encoded). */
const encodeRfc5987 = (name: string): string =>
  Array.from(
    new TextEncoder().encode(getBasename(name) || "file"),
    encodeRfc5987Byte,
  ).join("");

/** Build a Content-Disposition value with both ASCII filename and RFC 5987 filename*. */
const buildContentDisposition = (name: string): string => {
  const ascii = sanitizeAsciiFilename(name);
  const encoded = encodeRfc5987(name);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
};

/** Handle GET /attachment/:id */
const handleAttachmentDownload: TypedRouteHandler<
  "GET /attachment/:id"
> = async (request, { id }) => {
  if (!isStorageEnabled()) return notFoundResponse();

  // Extract and validate query params
  const url = new URL(request.url);
  const attendeeIdStr = url.searchParams.get("a");
  const exp = url.searchParams.get("exp");
  const sig = url.searchParams.get("sig");
  if (!attendeeIdStr || !exp || !sig) {
    return new Response("Forbidden", { status: 403 });
  }

  const attendeeId = parsePositiveInt(attendeeIdStr);
  if (attendeeId === null) return new Response("Forbidden", { status: 403 });

  // Verify signature and expiry
  const valid = await verifyAttachmentUrl(id, attendeeId, exp, sig);
  if (!valid) return new Response("Forbidden", { status: 403 });

  // Authorize against the exact (attendee, listing) booking row with a real
  // (quantity > 0) line — a no-quantity line stops authorizing downloads.
  const loaded = await readWhenPresent(
    listingWithCountPart(id),
    { hasBooking: activeBookingLineExistsPart(attendeeId, id) },
    (listing) => Boolean(listing.attachmentUrl),
  );
  if (!loaded) return notFoundResponse();
  if (!loaded.hasBooking) {
    return new Response("Forbidden", { status: 403 });
  }
  const { primary: listing } = loaded;

  // Download and decrypt from CDN
  const data = await downloadImage(listing.attachmentUrl);
  if (!data) return notFoundResponse();

  // Increment download counter (fire-and-forget)
  await incrementAttachmentDownloads(attendeeId, id);

  // Serve with Content-Disposition for proper download filename
  const contentType = getAttachmentMediaType(listing.attachmentName);
  const disposition = buildContentDisposition(listing.attachmentName);
  return new Response(data.buffer as BodyInit, {
    headers: {
      "content-disposition": disposition,
      "content-type": contentType,
    },
  });
};

/** Attachment routes */
const attachmentRoutes = defineRoutes({
  "GET /attachment/:id": handleAttachmentDownload,
});

export { attachmentRoutes };
