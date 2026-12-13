/**
 * Bulk email domain logic — recipient resolution, drafts and the marketing
 * unsubscribe footer.
 *
 * *Who* a message goes to (the audience/listing/attendee target registry)
 * lives in `#shared/bulk-email-targets/`. Sending itself lives in
 * `#shared/email/bulk.ts` (`sendBulkEmails`). This module turns a target into a
 * de-duplicated address list, validates drafts, and builds the send payload
 * plus unsubscribe footer.
 */

import type { OwnerKeyEncrypted } from "#crypto/sealed.ts";
import { decryptPiiBlob } from "#db/attendees/pii.ts";
import { hashEmail } from "#db/contact-preferences.ts";
import type { ImageUrls } from "#db/image-urls.ts";
import {
  filter,
  flatMap,
  map,
  mapNotNullish,
  pipe,
  sort,
  sum,
  sumOf,
  unique,
  uniqueBy,
} from "#fp";
import { loadTargetPiiBlobs } from "#shared/bulk-email-targets/registry.ts";
import {
  type BulkEmailTarget,
  isBulkEmailTarget,
  type TargetReader,
} from "#shared/bulk-email-targets/types.ts";
import { CRYPTO_CONCURRENCY, mapConcurrent } from "#shared/concurrency.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import {
  type BatchMessageOutcome,
  BULK_UNSUBSCRIBE_PLACEHOLDER,
  type BulkBatchResponse,
  type BulkEmailPayload,
  type BulkRecipient,
} from "#shared/email/bulk.ts";
import { cappedReply } from "#shared/email.ts";
import { tooLongErrorOrNull } from "#shared/forms/text-cap.ts";
import { shortFormImageId } from "#shared/images/short-form.ts";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { rewriteImageDestinations } from "#shared/markdown.ts";
import { markdownSource } from "#shared/markdown-source.ts";
import { nowMs } from "#shared/now.ts";
import { apiFaultText, paramFault } from "#shared/param-faults.ts";
import { parseJsonOrNull } from "#shared/read-json.ts";
import { parseEmail } from "#shared/validation/email.ts";
import { isRecord } from "#types";

// ── Recipient resolution ────────────────────────────────────────────

/** Trim, drop blanks, de-duplicate case-insensitively, and sort a list of emails. */
const dedupeEmails = (emails: string[]): string[] =>
  pipe(
    map((e: string) => e.trim()),
    filter((e) => e !== ""),
    uniqueBy((e) => e.toLowerCase()),
    sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())),
  )(emails);

/**
 * Resolve the de-duplicated recipient email list for a target. Requires the
 * admin private key to decrypt attendee PII. `now` is injectable for tests.
 */
export const resolveRecipientEmails: TargetReader<string[]> = async (
  target,
  privateKey,
  now = nowMs(),
) => {
  const blobs = await loadTargetPiiBlobs(target, now);
  const emails = await mapConcurrent(
    CRYPTO_CONCURRENCY,
    async (blob: OwnerKeyEncrypted) => {
      const pii = await decryptPiiBlob(blob, privateKey, false, {
        cache: false,
      });
      return pii.email;
    },
  )(blobs);
  return dedupeEmails(emails);
};

// ── Drafts ──────────────────────────────────────────────────────────

/** A composed-but-not-yet-sent bulk email, persisted between compose → preview → send. */
export type BulkEmailDraft = {
  readonly subject: string;
  readonly body: string;
  readonly marketing: boolean;
  readonly target: BulkEmailTarget;
};

const isBulkEmailDraft = (val: unknown): val is BulkEmailDraft =>
  isRecord(val) &&
  typeof val.subject === "string" &&
  typeof val.body === "string" &&
  typeof val.marketing === "boolean" &&
  isBulkEmailTarget(val.target);

/** Serialize a draft for storage in settings. */
export const serializeDraft = (draft: BulkEmailDraft): string =>
  JSON.stringify(draft);

/** Parse a stored draft, returning null for missing or malformed values. */
export const parseDraft = (raw: string): BulkEmailDraft | null => {
  if (!raw) return null;
  const parsed = parseJsonOrNull(raw);
  return isBulkEmailDraft(parsed) ? parsed : null;
};

type DraftValidation =
  | { valid: true; draft: BulkEmailDraft }
  | { valid: false; error: string };

/** The cleaned text of one required field, or the refusal that names it as
 * missing or as longer than its cap. The caller passes the clean that suits
 * the field, so a Markdown body keeps its indentation. */
const checkedText = (
  raw: string,
  field: string,
  max: number,
  clean: (text: string) => string,
): { ok: true; text: string } | { ok: false; error: string } => {
  const text = clean(raw);
  if (!text) {
    return {
      error: apiFaultText(paramFault("required", field, "is required")),
      ok: false,
    };
  }
  const tooLong = tooLongErrorOrNull([{ label: field, max, text }]);
  if (tooLong !== null) return { error: tooLong, ok: false };
  return { ok: true, text };
};

/** Validate form values into a draft (subject and body required, length-capped). */
export const validateDraftInput = (input: {
  subject: string;
  body: string;
  marketing: boolean;
  target: BulkEmailTarget;
}): DraftValidation => {
  const subject = checkedText(
    input.subject,
    "Subject",
    MAX_INPUT_LENGTH,
    (text) => text.trim(),
  );
  if (!subject.ok) return { error: subject.error, valid: false };

  const body = checkedText(
    input.body,
    "Message body",
    MAX_TEXTAREA_LENGTH,
    markdownSource,
  );
  if (!body.ok) return { error: body.error, valid: false };

  return {
    draft: {
      body: body.text,
      marketing: input.marketing,
      subject: subject.text,
      target: input.target,
    },
    valid: true,
  };
};

// ── Marketing footer + unsubscribe links ────────────────────────────

/** Absolute unsubscribe URL carrying the recipient's opaque email hash. */
const unsubscribeUrl = (hash: string): string =>
  `https://${getEffectiveDomain()}/unsubscribe?email=${encodeURIComponent(
    hash,
  )}`;

/** The image-url table an email body needs: email clients cannot read
 * root-relative sources, so every uid URL carries the site's origin. The
 * loaders build every entry with getImageProxyUrl, so each URL is
 * root-relative by construction. */
export const absoluteEmailImageUrls = (imageUrls: ImageUrls): ImageUrls =>
  new Map(
    [...imageUrls].map(([id, url]) => [
      id,
      `https://${getEffectiveDomain()}${url}`,
    ]),
  );

/** Replace a plain-text body's short-form image references
 * (`![alt](img#N)`) with the absolute URLs from the table, the text
 * counterpart of renderMarkdown's image resolution. A reference-style
 * picture (`![alt][name]` with `[name]: img#N`) resolves the same way, and
 * its definition's address resolves with it. Only a real reference carries
 * the rewrite. A web address, a link or prose that merely names an image
 * keeps its written form. A reference inside a code span or a fenced code
 * block keeps its written form. A picture in a table cell that holds an
 * escaped pipe keeps its written form too. The table rewrite skips that
 * cell, and the HTML render resolves the picture. The alt text keeps the
 * escapes a bracketed name carries. A reference the table lacks keeps its
 * written form: the HTML render shows the alt text. */
export const resolveImageReferences = (
  text: string,
  imageUrls: ImageUrls,
): string =>
  rewriteImageDestinations(text, (href) => {
    const id = shortFormImageId(href);
    return id === undefined ? undefined : imageUrls.get(id);
  });

const FOOTER_INTRO =
  "You're receiving this because you registered for one of our listings.";

/** HTML unsubscribe footer appended to marketing emails. */
const marketingFooterHtml = (url: string): string =>
  `<hr><p style="font-size:12px;color:#666">${FOOTER_INTRO} ` +
  `<a href="${url}">Unsubscribe or manage your preferences</a>.</p>`;

/** Plain-text unsubscribe footer appended to marketing emails. */
const marketingFooterText = (url: string): string =>
  `\n\n---\n${FOOTER_INTRO}\nUnsubscribe or manage your preferences: ${url}`;

/**
 * Build a bulk send payload from a recipient list.
 *
 * For marketing sends, unsubscribed addresses are dropped and each remaining
 * recipient gets an unsubscribe URL carrying that address's hash. The shared
 * template footer holds BULK_UNSUBSCRIBE_PLACEHOLDER, which the email layer
 * fills per recipient. Transactional sends go to everyone with no footer.
 */
export const buildBulkPayload = async (params: {
  subject: string;
  recipients: string[];
  bodyHtml: string;
  bodyText: string;
  marketing: boolean;
  unsubscribed: Set<string>;
}): Promise<BulkEmailPayload> => {
  // Recipients come from validated, stored addresses. Parse them through the
  // canonical validator so each carries the ValidEmail type the send API needs.
  // Drop any address that fails instead of sending blind.
  const validRecipients = mapNotNullish(parseEmail)(params.recipients);
  if (!params.marketing) {
    return {
      html: params.bodyHtml,
      recipients: validRecipients.map((to) => ({ to })),
      subject: params.subject,
      text: params.bodyText,
    };
  }
  const recipients: BulkRecipient[] = [];
  for (const to of validRecipients) {
    const hash = await hashEmail(to);
    if (params.unsubscribed.has(hash)) continue;
    recipients.push({ to, unsubscribeUrl: unsubscribeUrl(hash) });
  }
  return {
    html: params.bodyHtml + marketingFooterHtml(BULK_UNSUBSCRIBE_PLACEHOLDER),
    recipients,
    subject: params.subject,
    text: params.bodyText + marketingFooterText(BULK_UNSUBSCRIBE_PLACEHOLDER),
  };
};

// ── Contact-frequency insight ───────────────────────────────────────

export const contactFrequencySummary = (counts: number[]): string => {
  if (counts.length === 0) return "";
  const total = sum(counts);
  if (total === 0) {
    return "These attendees have never been contacted through this page.";
  }
  const average = total / counts.length;
  return Number.isInteger(average)
    ? `These attendees have been contacted through this page ${average} times each.`
    : `These attendees have been contacted through this page an average of ${average.toFixed(
        1,
      )} times each.`;
};

// ── Provider reply ──────────────────────────────────────────────────

const messageNoun = (count: number): string =>
  count === 1 ? "message" : "messages";

/** A sentence about one kind of message across every batch, or nothing at
 * all when the reply held none of that kind. */
const noteOn =
  (
    pick: (outcome: BatchMessageOutcome) => number,
    say: (count: number, batches: BulkBatchResponse[]) => string,
  ) =>
  (batches: BulkBatchResponse[]): string => {
    const count = sumOf((r: BulkBatchResponse) => pick(r.outcome))(batches);
    return count === 0 ? "" : say(count, batches);
  };

/** What the provider refused, said plainly after the reply itself. Silent
 * when it refused nothing, so a clean send reads as it always did. */
const refusedNote = noteOn(
  (outcome) => outcome.refused,
  (count, batches) => {
    const reasons = pipe(
      flatMap((r: BulkBatchResponse) => r.outcome.reasons),
      unique,
    )(batches);
    const why =
      reasons.length === 0 ? "" : ` ${cappedReply(reasons.join("; "))}.`;
    return ` It refused ${count} ${messageNoun(count)}.${why}`;
  },
);

/** Messages the provider took but did not report on. The operator must not
 * read this as a failure and send them all again. */
const unconfirmedNote = noteOn(
  (outcome) => outcome.unconfirmed,
  (count) =>
    ` It did not confirm ${count} ${messageNoun(count)}.` +
    " They may still have been sent. Check the provider before you send them" +
    " again.",
);

/**
 * One-line, human-readable summary of what the email provider said in reply to
 * a bulk send. Providers acknowledge a batch with queued message IDs or, on
 * failure, a reason — both worth surfacing to the sender and storing in the
 * log. Distinct per-batch replies are de-duplicated and the result is
 * length-capped. What the reply said about the messages inside an accepted
 * batch follows it.
 */
export const summarizeProviderResponse = (
  responses: readonly BulkBatchResponse[],
): string => {
  if (responses.length === 0) return "The email provider sent no response.";
  const batches = responses as BulkBatchResponse[];
  const parts = pipe(
    map((r: BulkBatchResponse) => {
      const body = r.body.trim();
      return body ? `HTTP ${r.status}: ${body}` : `HTTP ${r.status}`;
    }),
    unique,
  )(batches);
  const replied = `The email provider responded with ${cappedReply(parts.join("; "))}.`;
  return `${replied}${refusedNote(batches)}${unconfirmedNote(batches)}`;
};

// ── mailto fallback ─────────────────────────────────────────────────

/**
 * Build a `mailto:` link with the subject and body prefilled.
 *
 * A lone recipient goes directly in `To:`, because there is nobody to hide
 * them from. Multiple recipients go in BCC so they cannot see each other. In
 * that case, the draft addresses the owner's `businessEmail` when set, so `To:`
 * is not empty. This serves as a fallback without a bulk email provider, and
 * also appears alongside provider sending.
 */
export const buildMailtoLink = (
  emails: string[],
  subject: string,
  body: string,
  businessEmail = "",
): string => {
  const parts: string[] = [];
  let to = "";
  const [first, second] = emails;
  if (second !== undefined) {
    to = businessEmail;
    parts.push(`bcc=${emails.map((e) => encodeURIComponent(e)).join(",")}`);
  } else if (first !== undefined) {
    to = first;
  }
  if (subject) parts.push(`subject=${encodeURIComponent(subject)}`);
  if (body) {
    // Normalise CRLF/CR to LF first so each line break encodes to %0A instead
    // of %0D%0A. Some mail clients render %0D%0A as a stray ^M.
    const normalizedBody = body.replace(/\r\n?/g, "\n");
    parts.push(`body=${encodeURIComponent(normalizedBody)}`);
  }
  return `mailto:${encodeURIComponent(to)}?${parts.join("&")}`;
};
