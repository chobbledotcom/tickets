import { toBase64 } from "#crypto/utils.ts";
import { settingsRead } from "#db/settings/read.ts";
import { compact } from "#fp";
import {
  type FreeTextAnswers,
  loadOrderAnswerLines,
} from "#shared/email/answers.ts";
import { appendEmailHtml } from "#shared/email/footer.ts";
import {
  deliverRegistrationEmail,
  type EmailAttachment,
  type EmailConfig,
  type EmailEntry,
  type EmailMessage,
  getActiveEmailConfig,
} from "#shared/email.ts";
import {
  type BuyerEntryGroup,
  buildTemplateData,
  buyerEntryGroups,
  collapsedPackageSummary,
  renderEmailContent,
} from "#shared/email-renderer.ts";
import { qrPng } from "#shared/qr.ts";
import {
  loadRegistrationPackageFacts,
  RegistrationDeliveryError,
  type RegistrationDeliveryResult,
  type RegistrationPackageFacts,
  waitForRegistrationDeliveries,
} from "#shared/registration-package-facts.ts";
import { firstOf } from "#shared/required-value.ts";
import {
  generateSvgTicket,
  type SvgTicketData,
  ticketBodyBlock,
} from "#shared/svg-ticket.ts";
import { buildCheckinUrl, buildTicketUrl } from "#shared/ticket-url.ts";
import { parseEmail, type ValidEmail } from "#shared/validation/email.ts";

interface RegistrationEmailDelivery {
  attendeeEmail: ValidEmail | null;
  businessEmail: ValidEmail | null;
  config: EmailConfig;
}

/** The email side's outcome, split by message. The buyer's confirmation is
 * the message a pending flag speaks of. The owner's admin copy is a
 * different message, and no pending flag represents it. */
export type RegistrationEmailResult = RegistrationDeliveryResult & {
  buyerFailed: boolean;
  ownerFailed: boolean;
};

export const registrationEmailDelivery = (
  entries: EmailEntry[],
): RegistrationEmailDelivery | null => {
  const config = getActiveEmailConfig();
  if (!config) return null;
  const attendeeRaw = entries[0]?.attendee.email;
  const attendeeEmail = attendeeRaw ? parseEmail(attendeeRaw) : null;
  const businessEmail = parseEmail(settingsRead.businessEmail);
  return attendeeEmail || businessEmail
    ? { attendeeEmail, businessEmail, config }
    : null;
};

/** Whether the buyer's confirmation email will be attempted: the email setup
 * is active and the attendee carries an address. The owner's admin copy is a
 * different message to a different reader. A send that delivers that copy
 * alone has not attempted the buyer's confirmation. It must not clear the
 * buyer's pending-email flag. */
export const buyerConfirmationAttempted = (entries: EmailEntry[]): boolean => {
  const delivery = registrationEmailDelivery(entries);
  return delivery !== null && delivery.attendeeEmail !== null;
};

const buildSvgTicketData = (entry: EmailEntry): SvgTicketData => ({
  attendeeDate: entry.attendee.date,
  checkinUrl: buildCheckinUrl(entry.attendee.ticket_token),
  listingDate: entry.listing.date,
  listingLocation: entry.listing.location,
  listingName: entry.listing.name,
  pricePaid: entry.attendee.price_paid,
  purchaseOnly: entry.listing.purchaseOnly,
  quantity: entry.attendee.quantity,
});

const collapsedSvgTicketData = (
  entries: EmailEntry[],
  packageName: string,
): SvgTicketData => {
  const [firstEntry] = firstOf(
    entries,
    "collapsedSvgTicketData: empty entries",
  );
  const summary = collapsedPackageSummary(entries);
  return {
    attendeeDate: summary.widestDated?.attendee.date ?? null,
    checkinUrl: buildCheckinUrl(firstEntry.attendee.ticket_token),
    listingDate: "",
    listingLocation: "",
    listingName: packageName,
    pricePaid: summary.pricePaid,
    purchaseOnly: entries.every((entry) => entry.listing.purchaseOnly),
    quantity: summary.quantity,
  };
};

/** The QR picture the message body shows. The attached file stays the SVG. */
interface QrPicture {
  /** Id the body's `cid:` reference names. */
  contentId: string;
  png: Uint8Array;
}

interface Ticket {
  data: SvgTicketData;
  /** The attached file: ticket.svg, or ticket-<n>.svg for several tickets. */
  filename: string;
  /** Null when the ticket has no check-in, as a purchase-only booking has. */
  qr: QrPicture | null;
  svg: string;
}

const buildTickets = async (
  groups: readonly BuyerEntryGroup[],
): Promise<Ticket[]> => {
  const ticketDataList = groups.map((group) =>
    group.hiddenPackageName === undefined
      ? buildSvgTicketData(
          firstOf(group.entries, "buildTickets: empty group")[0],
        )
      : collapsedSvgTicketData(group.entries, group.hiddenPackageName),
  );
  return await Promise.all(
    ticketDataList.map(async (data, index) => {
      const name =
        ticketDataList.length === 1 ? "ticket" : `ticket-${index + 1}`;
      return {
        data,
        filename: `${name}.svg`,
        qr: data.purchaseOnly
          ? null
          : { contentId: `${name}.png`, png: await qrPng(data.checkinUrl) },
        svg: await generateSvgTicket(data),
      };
    }),
  );
};

const ticketAttachments = (tickets: readonly Ticket[]): EmailAttachment[] =>
  tickets.flatMap((ticket) => [
    {
      content: toBase64(new TextEncoder().encode(ticket.svg)),
      contentType: "image/svg+xml",
      filename: ticket.filename,
    },
    ...(ticket.qr === null
      ? []
      : [
          {
            content: toBase64(ticket.qr.png),
            contentId: ticket.qr.contentId,
            contentType: "image/png",
            filename: ticket.qr.contentId,
          },
        ]),
  ]);

/** The tickets shown after the message in the buyer's HTML email. */
const ticketsHtml = (tickets: readonly Ticket[]): string =>
  tickets
    .map((ticket) => ticketBodyBlock(ticket.data, ticket.qr?.contentId ?? null))
    .join("\n");

type RenderedDelivery = {
  errors: readonly unknown[];
  message: EmailMessage & { buyerCopy: boolean };
};

type RegistrationRenderContext = {
  answerLines: Awaited<ReturnType<typeof loadOrderAnswerLines>>;
  attendeeEmail: ValidEmail | null;
  businessEmail: ValidEmail | null;
  currency: string;
  entries: EmailEntry[];
  facts: RegistrationPackageFacts;
  ticketUrl: string;
};

const templateDataFor = (
  ctx: RegistrationRenderContext,
  hidePackageMembers: boolean,
) =>
  buildTemplateData(ctx.entries, ctx.currency, ctx.ticketUrl, {
    answerLines: ctx.answerLines,
    hidePackageMembers,
    packageDisplays: ctx.facts.displays,
  });

const renderBuyerMessage = async (
  ctx: RegistrationRenderContext,
  attendeeEmail: ValidEmail,
): Promise<RenderedDelivery> => {
  const groups = buyerEntryGroups(ctx.entries, ctx.facts.displays);
  const data = await templateDataFor(ctx, true);
  const [rendered, tickets] = await Promise.all([
    renderEmailContent("confirmation", data),
    buildTickets(groups),
  ]);
  const { errors, ...content } = rendered;
  return {
    errors,
    message: {
      ...content,
      attachments: ticketAttachments(tickets),
      buyerCopy: true,
      html: appendEmailHtml(rendered.html, ticketsHtml(tickets)),
      replyTo: ctx.businessEmail || undefined,
      to: attendeeEmail,
    },
  };
};

const renderOwnerMessage = async (
  ctx: RegistrationRenderContext,
  businessEmail: ValidEmail,
): Promise<RenderedDelivery> => {
  const data = await templateDataFor(ctx, false);
  const { errors, ...content } = await renderEmailContent("admin", data);
  return {
    errors,
    message: {
      ...content,
      buyerCopy: false,
      replyTo: ctx.attendeeEmail || undefined,
      to: businessEmail,
    },
  };
};

export const sendRegistrationEmails = async (
  entries: EmailEntry[],
  currency: string,
  suppliedFacts?: RegistrationPackageFacts,
  freeTexts?: FreeTextAnswers,
): Promise<RegistrationEmailResult> => {
  const delivery = registrationEmailDelivery(entries);
  if (!delivery) {
    return { buyerFailed: false, failed: false, ownerFailed: false };
  }
  const { attendeeEmail, businessEmail, config } = delivery;
  const facts =
    suppliedFacts === undefined
      ? await loadRegistrationPackageFacts(entries)
      : suppliedFacts;
  const ctx: RegistrationRenderContext = {
    answerLines: await loadOrderAnswerLines(entries, freeTexts),
    attendeeEmail,
    businessEmail,
    currency,
    entries,
    facts,
    ticketUrl: buildTicketUrl(entries),
  };
  const renderedDeliveries = compact([
    attendeeEmail ? await renderBuyerMessage(ctx, attendeeEmail) : null,
    businessEmail ? await renderOwnerMessage(ctx, businessEmail) : null,
  ]);
  const messages = renderedDeliveries.map((one) => one.message);
  const templateErrors = renderedDeliveries.flatMap((one) => one.errors);

  // The template errors are not deliveries: a render can carry errors while
  // the message still goes out. They ride the combined result and throw
  // path, and never speak for either side's flag.
  const attempts = messages.map((message) => ({
    buyerCopy: message.buyerCopy,
    promise: deliverRegistrationEmail(config, message),
  }));
  const outcomes = await Promise.all(
    attempts.map(async (one) => {
      try {
        const value = await one.promise;
        return { buyerCopy: one.buyerCopy, failed: !value.delivered };
      } catch {
        // A rejected send counts as a failed delivery for this side.
        return { buyerCopy: one.buyerCopy, failed: true };
      }
    }),
  );
  const sideFailed = (buyerCopy: boolean): boolean =>
    outcomes.some((one) => one.buyerCopy === buyerCopy && one.failed);
  const buyerFailed = sideFailed(true);
  const ownerFailed = sideFailed(false);
  return {
    ...(await waitForRegistrationDeliveries(
      [
        ...attempts.map((one) => one.promise),
        ...templateErrors.map((error) => Promise.reject(error)),
      ],
      // The combined throw carries the per-message outcomes with it. The
      // flag reconciliation then reads a template error's send as accepted
      // or refused per side.
      (error) =>
        new RegistrationDeliveryError(
          error.failed,
          error.reasons,
          buyerFailed,
          ownerFailed,
        ),
    )),
    buyerFailed,
    ownerFailed,
  };
};
