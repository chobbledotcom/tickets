/** Admin invoice routes: list, create, view, cancel, and delete. */

import * as v from "valibot";
import { decryptWithOwnerKey } from "#crypto/hybrid.ts";
import {
  type OrderSummary,
  storedOrderSummaryPart,
} from "#db/attendees/balance.ts";
import { attendeeNames, openStoredContact } from "#db/attendees/queries.ts";
import { readPart } from "#db/fill-together.ts";
import {
  cancelInvoice,
  createInvoiceOrNull,
  getAdminInvoiceOrNull,
  getInvoices,
  type InvoiceRow,
  type InvoiceSnapshot,
  invoiceCustomerPart,
  nextInvoiceNumber,
} from "#db/invoices.ts";
import { records } from "#db/record-table.ts";
import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import { withAuth } from "#routes/auth.ts";
import { applyFlash } from "#routes/csrf.ts";
import { createIdEntityHandler } from "#routes/entity.ts";
import {
  adminRedirect,
  errorRedirect,
  htmlResponse,
} from "#routes/response.ts";
import {
  authPageAt,
  formGuardAt,
  formPolicyAt,
  pageGuardAt,
} from "#routes/route-gates.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { getActiveEmailConfig } from "#shared/email.ts";
import { sendEmailOk } from "#shared/email-ok.ts";
import type { FormParams } from "#shared/form-data.ts";
import {
  buildInvoiceBodyData,
  type InvoiceBodyData,
  renderInvoiceBody,
  renderInvoiceText,
} from "#shared/invoices/body.ts";
import { openInvoiceBody } from "#shared/invoices/seal.ts";
import { invoiceShareUrl } from "#shared/invoices/share.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { markdownSource } from "#shared/markdown-source.ts";
import { nowIso } from "#shared/now.ts";
import { orderLineItems } from "#shared/order-line-items.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { parseEmail, type ValidEmail } from "#shared/validation/email.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";
import { paramOr, readSearchParams } from "#shared/validation/params.ts";
import {
  adminInvoiceNewPage,
  adminInvoicePage,
  adminInvoicePreviewPage,
  adminInvoicesPage,
} from "#templates/admin/invoices.tsx";
import { getInvoiceForm } from "#templates/fields/invoice.ts";
import { INVOICE_BODY_TEMPLATE } from "#templates/invoice/defaults.ts";

/** Send one invoice email, returning false when no provider is configured or
 *  the provider refused it. The invoice itself is already stored. */
const sendInvoiceEmail = async (
  invoice: InvoiceRow,
  bodyHtml: string,
  shareUrl: string,
  to: ValidEmail,
): Promise<boolean> => {
  const config = getActiveEmailConfig();
  if (config === null) return false;
  return sendEmailOk(config, {
    html:
      `${bodyHtml}<p><a href="${escapeHtml(shareUrl)}">` +
      `${escapeHtml(t("invoices.email.view"))}</a></p>`,
    subject: t("invoices.email.subject", { number: invoice.id }),
    text: t("invoices.email.text", { number: invoice.id, url: shareUrl }),
    to,
  });
};

/** The success note: whether the email went out. */
const createdMessage = (number: number, delivered: boolean): string =>
  t(
    delivered
      ? "invoices.success.created_and_emailed"
      : "invoices.success.created_without_email",
    { number },
  );

const handleInvoicesGet = authPageAt("invoices")(
  async (session, _request, flash) => {
    const privateKey = await requireRequestPrivateKey();
    const { contacts, invoices } = await getInvoices();
    return adminInvoicesPage({
      attendeeNames: await attendeeNames(contacts, privateKey),
      flash,
      invoices,
      session,
    });
  },
);

const InvoiceNewQuerySchema = v.object({
  attendee: paramOr(PositiveIntSchema, null),
});

const handleInvoiceNewGet: TypedRouteHandler<"GET /admin/invoices/new"> =
  authPageAt("invoiceNew")(async (session, request, flash) => {
    const { attendee: attendeeId } = readSearchParams(
      request,
      InvoiceNewQuerySchema,
    );
    return adminInvoiceNewPage({
      attendeeId,
      flash,
      nextNumber: await nextInvoiceNumber(),
      session,
    });
  });

/** What a validated create form loaded: the booking, its money, and the
 *  number the invoice will take. */
type InvoiceDraft = InvoiceSnapshot & {
  attendee: { email: string; name: string };
  attendeeId: number;
  number: number;
  summary: OrderSummary;
};

/** Read the create form and load what an invoice needs, or the redirect that
 *  explains why the site refused it. */
const loadInvoiceDraft = async (
  form: FormParams,
): Promise<Response | InvoiceDraft> => {
  const newInvoicePath = adminPath("invoiceNew", {});
  const checked = getInvoiceForm().validate(form);
  if (!checked.valid) return errorRedirect(newInvoicePath, checked.error);
  const { attendeeId, number } = checked.values;
  // Read the order now, but only decrypt its names if the draft is valid.
  const order = storedOrderSummaryPart(attendeeId);
  const [customer] = await readPart(
    invoiceCustomerPart(attendeeId, number),
    order.reads,
  );
  if (!customer) {
    return errorRedirect(newInvoicePath, t("invoices.error.attendee_missing"));
  }
  const amountDue = Number(customer.amountDue);
  if (amountDue <= 0) {
    return errorRedirect(newInvoicePath, t("invoices.error.nothing_due"));
  }
  if (customer.hasOpenInvoice) {
    return errorRedirect(
      newInvoicePath,
      t("invoices.error.open_invoice_exists"),
    );
  }
  if (customer.numberTaken) {
    return errorRedirect(newInvoicePath, t("invoices.error.number_taken"));
  }
  const { email, name } = await openStoredContact(
    customer.piiBlob,
    await requireRequestPrivateKey(),
  );
  return {
    amountDue,
    attendee: { email, name },
    attendeeId,
    number,
    piiBlob: customer.piiBlob,
    summary: await order.rows(),
  };
};

/** The facts an invoice for a draft states, ready for the site's template. */
const draftBodyData = async (draft: InvoiceDraft): Promise<InvoiceBodyData> =>
  buildInvoiceBodyData({
    created: nowIso(),
    customer: draft.attendee,
    lines: await orderLineItems(draft.summary.lines, t("invoices.package")),
    number: draft.number,
    totals: {
      due: draft.amountDue,
      paid: draft.summary.depositPaid,
      total: draft.summary.fullPrice,
    },
  });

/** Run one step of the create flow with the booking's draft and the invoice
 *  text the form carries. Answer with the redirect that refused either. A form
 *  with no text field uses `missingText`. A blank field asks for the built-in
 *  text, because a create of blank text stores that text. */
const withInvoiceForm = async (
  form: FormParams,
  missingText: string,
  use: ResponseHandler<[draft: InvoiceDraft, template: string]>,
): Promise<Response> => {
  const hasText = form.has("body");
  // The invoice text renders as Markdown, so its indentation stays.
  const submitted = markdownSource(form.get("body") ?? "");
  if (submitted.length > MAX_TEXTAREA_LENGTH) {
    return errorRedirect(
      adminPath("invoiceNew", {}),
      t("invoices.error.body_too_long"),
    );
  }
  const template = hasText
    ? submitted === ""
      ? INVOICE_BODY_TEMPLATE
      : submitted
    : missingText;
  const draft = await loadInvoiceDraft(form);
  return draft instanceof Response ? draft : use(draft, template);
};

/** The preview step: validate the form, then show the invoice template the
 *  operator edits and the invoice it makes for this booking. Sending the form
 *  again from the preview page re-renders the invoice with the edited text. */
const handleInvoicePreviewPost: TypedRouteHandler<
  "POST /admin/invoices/preview"
> = (request) =>
  withAuth(request, formPolicyAt("invoicePreview"), async (session, form) =>
    withInvoiceForm(
      form,
      settings.invoiceBodyTemplate === ""
        ? INVOICE_BODY_TEMPLATE
        : settings.invoiceBodyTemplate,
      async (draft, template) => {
        const data = await draftBodyData(draft);
        return htmlResponse(
          adminInvoicePreviewPage({
            attendeeEmail: draft.attendee.email,
            attendeeId: draft.attendeeId,
            attendeeName: draft.attendee.name,
            // Only a configured provider with a usable address sends.
            delivered:
              getActiveEmailConfig() !== null &&
              parseEmail(draft.attendee.email) !== null,
            number: draft.number,
            previewHtml: renderInvoiceBody(
              await renderInvoiceText(data, template),
            ),
            session,
            template,
          }),
        );
      },
    ),
  );

/** Store the edited invoice, email it, and redirect to its page. */
const handleInvoiceNewPost: TypedRouteHandler<"POST /admin/invoices/new"> = (
  request,
) =>
  withAuth(request, formPolicyAt("invoiceNew"), async (_session, form) =>
    withInvoiceForm(form, INVOICE_BODY_TEMPLATE, async (draft, template) => {
      const bodyHtml = renderInvoiceBody(
        await renderInvoiceText(await draftBodyData(draft), template),
      );
      const saved = await createInvoiceOrNull({
        amountDue: draft.amountDue,
        attendeeId: draft.attendeeId,
        bodyHtml,
        created: nowIso(),
        id: draft.number,
        piiBlob: draft.piiBlob,
      });
      if (!saved) {
        return errorRedirect(
          adminPath("invoiceNew", {}),
          t("invoices.error.out_of_date"),
        );
      }
      await settings.update.invoiceBodyTemplate(
        template === INVOICE_BODY_TEMPLATE ? "" : template,
      );
      const { invoice, shareToken } = saved;
      const shareUrl = invoiceShareUrl(shareToken);
      const email = parseEmail(draft.attendee.email);
      const delivered =
        email !== null &&
        (await sendInvoiceEmail(invoice, bodyHtml, shareUrl, email));
      return adminRedirect(
        "invoice",
        { id: invoice.id },
        createdMessage(draft.number, delivered),
        true,
      );
    }),
  );

/** One invoice page, loaded and gated by the shared record-page factory. */
const invoicePageFor = createIdEntityHandler(getAdminInvoiceOrNull)(
  pageGuardAt("invoice"),
);

const handleInvoiceGet: TypedRouteHandler<"GET /admin/invoices/:id"> =
  invoicePageFor(
    async ({ body, piiBlob, shareToken, ...invoice }, session, request) => {
      const privateKey = await requireRequestPrivateKey();
      const [attendee, token] = await Promise.all([
        openStoredContact(piiBlob, privateKey),
        decryptWithOwnerKey(shareToken, privateKey),
      ]);
      return htmlResponse(
        adminInvoicePage({
          attendeeEmail: attendee.email,
          attendeeName: attendee.name,
          bodyHtml: await openInvoiceBody(body, token),
          flash: applyFlash(request),
          invoice,
          session,
          shareUrl: invoiceShareUrl(token),
        }),
      );
    },
  );

/** A command route on one stored invoice, gated by its route declaration. */
const invoiceCommand = (pattern: AdminDestinationId) =>
  createIdEntityHandler(records.invoices.find)(formGuardAt(pattern));

/** A command on one stored invoice answers 404 when its row is gone. */
const handleInvoiceCancelPost: TypedRouteHandler<"POST /admin/invoices/:id/cancel"> =
  invoiceCommand("invoiceCancel")(async (invoice) => {
    if (!(await cancelInvoice(invoice.id))) {
      return errorRedirect(
        adminPath("invoice", { id: invoice.id }),
        t("invoices.error.not_open"),
      );
    }
    return adminRedirect(
      "invoice",
      { id: invoice.id },
      t("invoices.success.cancelled", { number: invoice.id }),
      true,
    );
  });

const handleInvoiceDeletePost: TypedRouteHandler<"POST /admin/invoices/:id/delete"> =
  invoiceCommand("invoiceDelete")(async (invoice) => {
    await records.invoices.remove(invoice.id);
    return adminRedirect(
      "invoices",
      {},
      t("invoices.success.deleted", { number: invoice.id }),
      true,
    );
  });

export const adminHandlers = defineAdminRoutes({
  "GET /admin/invoices": handleInvoicesGet,
  "GET /admin/invoices/:id": handleInvoiceGet,
  "GET /admin/invoices/new": handleInvoiceNewGet,
  "POST /admin/invoices/:id/cancel": handleInvoiceCancelPost,
  "POST /admin/invoices/:id/delete": handleInvoiceDeletePost,
  "POST /admin/invoices/new": handleInvoiceNewPost,
  "POST /admin/invoices/preview": handleInvoicePreviewPost,
});
