import * as v from "valibot";
import { settingsRead } from "#db/settings/read.ts";
import { chunk, mapSequential, partition, sumOf } from "#fp";
import { withPromotionFooter } from "#shared/email/footer.ts";
import {
  bearerAuth,
  type EmailConfig,
  type EmailRequest,
  failureReason,
  mailgunForm,
  sendEmailRequest,
} from "#shared/email.ts";
import { ErrorCode, logError } from "#shared/logger.ts";
import { parseJsonOrNull } from "#shared/read-json.ts";
import { itemAt } from "#shared/required-value.ts";
import { emailHost, type ValidEmail } from "#shared/validation/email.ts";

export const BULK_UNSUBSCRIBE_PLACEHOLDER = "%%bulk_unsubscribe_url%%";

export type BulkRecipient = { to: ValidEmail; unsubscribeUrl?: string };

export interface BulkEmailPayload {
  html: string;
  recipients: BulkRecipient[];
  subject: string;
  text: string;
}

type BulkTemplate = Pick<BulkEmailPayload, "subject" | "html" | "text">;

const fillUnsubscribe = (template: string, value: string): string =>
  template.replaceAll(BULK_UNSUBSCRIBE_PLACEHOLDER, value);

type BulkBatchBuilder = (
  config: EmailConfig,
  template: BulkTemplate,
  batch: BulkRecipient[],
) => EmailRequest;

/** What one batch's reply said about the messages inside it. */
export interface BatchMessageOutcome {
  /** One reason per refused message, redacted for the operator. */
  reasons: string[];
  /** How many of the batch's messages the provider refused outright. */
  refused: number;
  /** How many messages the reply did not account for. The provider took the
   * batch, so delivery status is unknown. They are neither sent nor refused,
   * and either claim is one we cannot stand behind. */
  unconfirmed: number;
}

/** What a reply says, before it is counted. A place that is neither
 * confirmed nor refused is one the reply did not account for. */
interface AcceptedBatch {
  /** Places in the batch whose message the provider said it took. */
  confirmed: number[];
  /** One reason per refused message, when the reply gave one. */
  reasons: string[];
  /** Places in the batch whose message the provider refused. */
  refused: number[];
}

const everyPlace = (size: number): number[] =>
  Array.from({ length: size }, (_, index) => index);

/** A request the provider refused loses every message in the batch. Its
 * status is the whole reason, so it names none per message. */
const wholeBatchRefused = (size: number): AcceptedBatch => ({
  confirmed: [],
  reasons: [],
  refused: everyPlace(size),
});

/** Reads an accepted reply for what it says about each message. */
type AcceptedReplyReader = (body: string, batchSize: number) => AcceptedBatch;

interface BulkProviderSpec {
  build: BulkBatchBuilder;
  maxBatchSize: number;
  readAcceptedReply: AcceptedReplyReader;
}

/** Most providers take or refuse a whole batch, so the status says it all. */
const acceptedMeansSent: AcceptedReplyReader = (_body, batchSize) => ({
  confirmed: everyPlace(batchSize),
  reasons: [],
  refused: [],
});

/** Postmark answers a batch with one result per message. `ErrorCode` is 0
 * on the messages it took. */
const PostmarkResultsSchema = v.array(
  v.looseObject({ ErrorCode: v.number(), Message: v.string() }),
);

/** Postmark can answer 200 and still refuse a message inside the batch, for
 * example a suppressed recipient, so read every result. Postmark took the
 * batch, so an unreadable reply leaves those messages unconfirmed. They are
 * neither claimed as sent nor called refused, because we cannot stand behind
 * either claim. */
const readPostmarkReply: AcceptedReplyReader = (body, batchSize) => {
  const results = v.safeParse(PostmarkResultsSchema, parseJsonOrNull(body));
  if (!results.success || results.output.length !== batchSize) {
    return { confirmed: [], reasons: [], refused: [] };
  }
  const indexed = results.output.map((result, index) => ({ index, result }));
  const [okItems, refusedItems] = partition(
    ({
      result,
    }: {
      index: number;
      result: { ErrorCode: number; Message: string };
    }) => result.ErrorCode === 0,
  )(indexed);
  return {
    confirmed: okItems.map(({ index }) => index),
    reasons: refusedItems.map(({ result }) =>
      failureReason(`Postmark error ${result.ErrorCode}: ${result.Message}`),
    ),
    refused: refusedItems.map(({ index }) => index),
  };
};

const mailgunBulk =
  (host: string): BulkBatchBuilder =>
  (config, template, batch) => {
    const form = mailgunForm(config);
    for (const recipient of batch) form.append("to", recipient.to);
    form.append("subject", template.subject);
    form.append("html", fillUnsubscribe(template.html, "%recipient.unsub%"));
    form.append("text", fillUnsubscribe(template.text, "%recipient.unsub%"));
    form.append(
      "recipient-variables",
      JSON.stringify(
        Object.fromEntries(
          batch.map((recipient) => [
            recipient.to,
            recipient.unsubscribeUrl ? { unsub: recipient.unsubscribeUrl } : {},
          ]),
        ),
      ),
    );
    return [
      `https://${host}/v3/${emailHost(config.fromAddress)}/messages`,
      { Authorization: `Basic ${btoa(`api:${config.apiKey}`)}` },
      form,
    ];
  };

const BULK_PROVIDERS = {
  "mailgun-eu": {
    build: mailgunBulk("api.eu.mailgun.net"),
    maxBatchSize: 1000,
    readAcceptedReply: acceptedMeansSent,
  },
  "mailgun-us": {
    build: mailgunBulk("api.mailgun.net"),
    maxBatchSize: 1000,
    readAcceptedReply: acceptedMeansSent,
  },
  postmark: {
    build: (config, template, batch) => [
      "https://api.postmarkapp.com/email/batch",
      { Accept: "application/json", "X-Postmark-Server-Token": config.apiKey },
      batch.map((recipient) => ({
        From: config.fromAddress,
        HtmlBody: fillUnsubscribe(
          template.html,
          recipient.unsubscribeUrl ?? "",
        ),
        Subject: template.subject,
        TextBody: fillUnsubscribe(
          template.text,
          recipient.unsubscribeUrl ?? "",
        ),
        To: recipient.to,
      })),
    ],
    maxBatchSize: 500,
    readAcceptedReply: readPostmarkReply,
  },
  /* jscpd:ignore-start -- provider-specific bulk email payload builder */
  resend: {
    build: (config, template, batch) => [
      "https://api.resend.com/emails/batch",
      bearerAuth(config.apiKey),
      batch.map((recipient) => ({
        from: config.fromAddress,
        html: fillUnsubscribe(template.html, recipient.unsubscribeUrl ?? ""),
        subject: template.subject,
        text: fillUnsubscribe(template.text, recipient.unsubscribeUrl ?? ""),
        to: [recipient.to],
      })),
    ],
    maxBatchSize: 100,
    readAcceptedReply: acceptedMeansSent,
  },
  /* jscpd:ignore-end */
  sendgrid: {
    build: (config, template, batch) => [
      "https://api.sendgrid.com/v3/mail/send",
      bearerAuth(config.apiKey),
      {
        content: [
          {
            type: "text/plain",
            value: fillUnsubscribe(template.text, "-unsub-"),
          },
          {
            type: "text/html",
            value: fillUnsubscribe(template.html, "-unsub-"),
          },
        ],
        from: { email: config.fromAddress },
        personalizations: batch.map((recipient) => ({
          to: [{ email: recipient.to }],
          ...(recipient.unsubscribeUrl
            ? { substitutions: { "-unsub-": recipient.unsubscribeUrl } }
            : {}),
        })),
        subject: template.subject,
      },
    ],
    maxBatchSize: 1000,
    readAcceptedReply: acceptedMeansSent,
  },
} as const satisfies Record<EmailConfig["provider"], BulkProviderSpec>;

export interface BulkBatchResponse {
  body: string;
  /** What this batch's reply said about its own messages. */
  outcome: BatchMessageOutcome;
  status: number;
}

export interface BulkSendResult {
  attempted: number;
  /** Recipients the provider refused. */
  failed: number;
  responses: BulkBatchResponse[];
  /** Recipients whose message the reply confirmed, for the contact history
   * and the sent count. A message left unconfirmed is not here. */
  taken: ValidEmail[];
}

const sendBulkBatch = async (
  config: EmailConfig,
  spec: BulkProviderSpec,
  message: BulkTemplate,
  batch: BulkRecipient[],
  signal: AbortSignal | null,
): Promise<{ response: BulkBatchResponse; taken: ValidEmail[] }> => {
  const { ok, status, text } = await sendEmailRequest(
    spec.build(config, message, batch),
    signal,
  );
  // A refused request loses the whole batch. An accepted one can still
  // refuse, or fail to account for, messages inside it.
  const accepted = ok
    ? spec.readAcceptedReply(text, batch.length)
    : wholeBatchRefused(batch.length);
  // Only a message the reply confirmed counts as taken. An unaccounted
  // message is not claimed as sent. Claiming it as sent creates a delivery
  // record and operator message we cannot stand behind.
  const taken = accepted.confirmed.map(
    (place) => itemAt(batch, place, "confirmed recipient missing").to,
  );
  const outcome: BatchMessageOutcome = {
    reasons: accepted.reasons,
    refused: accepted.refused.length,
    unconfirmed:
      batch.length - accepted.confirmed.length - accepted.refused.length,
  };
  if (outcome.refused > 0) {
    logError({
      code: ErrorCode.EMAIL_SEND,
      detail: `bulk status=${status} provider=${config.provider} count=${outcome.refused}`,
    });
  }
  return { response: { body: text, outcome, status }, taken };
};

export const sendBulkEmails = async (
  config: EmailConfig,
  payload: BulkEmailPayload,
  signal: AbortSignal | null = null,
): Promise<BulkSendResult> => {
  const spec = BULK_PROVIDERS[config.provider];
  const { recipients, ...template } = payload;
  const message = withPromotionFooter(
    template,
    settingsRead.chobbleCreditInEmails,
  );
  const batches = chunk(spec.maxBatchSize)(recipients);
  const results = await mapSequential((batch: BulkRecipient[]) =>
    sendBulkBatch(config, spec, message, batch, signal),
  )(batches);
  const responses = results.map((result) => result.response);
  return {
    attempted: recipients.length,
    failed: sumOf((response: BulkBatchResponse) => response.outcome.refused)(
      responses,
    ),
    responses,
    taken: results.flatMap((result) => result.taken),
  };
};
