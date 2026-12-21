/**
 * The tabbed /admin/attendees/:id entity page. The banner (status + notes) is
 * visible on every tab, because a system-note alert must never hide behind one.
 * Submit handlers live in attendee-form-routes.ts, loaders in
 * attendee-page-data.ts.
 */

import type { AttendeeStatus } from "#db/attendee-statuses.ts";
import { balanceStateOf } from "#db/attendees/balance.ts";
import { readPage } from "#db/fill-together.ts";
import { packagePathsPart } from "#db/groups.ts";
import type { SystemNote } from "#db/notes/types.ts";
import {
  loadPaymentMoveSnapshot,
  type PaymentMoveSnapshot,
} from "#db/payment-admit-move.ts";
import type { RefundPaymentReferenceSet } from "#db/payment-references.ts";
import { settingsRead } from "#db/settings/read.ts";
import { loadBookingStock } from "#db/stock/booking-stock.ts";
import type { PaymentWorkStatus } from "#payment/admit-move.ts";
import { bookingsFromExisting } from "#routes/admin/attendee-form-dates.ts";
import {
  type CustomerMoneyRecord,
  loadAttendeeLedger,
} from "#routes/admin/attendee-ledger-panel.ts";
import { loadAttendeeLogistics } from "#routes/admin/attendee-logistics-tab.ts";
import {
  attendeeBannerPart,
  type CustomerRecord,
  loadAttendeeBannerData,
  loadAttendeeOverview,
  loadAttendeeRecord,
} from "#routes/admin/attendee-overview-data.ts";
import {
  buildEditFormFromAttendee,
  buildTemplateData,
  getRenderListings,
  loadAttendeeActivity,
} from "#routes/admin/attendee-page-data.ts";
import { questionsForExistingPart } from "#routes/admin/attendee-questions.ts";
import type { AttendeePageWarnings } from "#routes/admin/attendee-warnings.ts";
import { loadMergePanel } from "#routes/admin/attendees-merge.ts";
import {
  attendeeActions,
  paymentRecoveryAction,
} from "#routes/admin/attendees-route-helpers.ts";
import {
  type ActionDef,
  defineEntityPage,
  type EntityPage,
  overviewTab,
  type PageCtx,
  panelWithBanner,
  type SlotLoader,
} from "#routes/admin/entity-pages.ts";
import { panelTab } from "#routes/admin/entity-write-tab.ts";
import { refundReferenceProblemMessage } from "#routes/admin/refunds/readiness-problem.ts";
import type { AuthSession } from "#routes/auth.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { adminRecordPath } from "#shared/admin-surface.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { withReturnUrl } from "#shared/return-url-field.tsx";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { AttendeeFormPanel } from "#templates/admin/attendee-form.tsx";
import { AttendeeLedgerPanel } from "#templates/admin/attendee-ledger-panel.tsx";
import { AttendeeLogisticsPanel } from "#templates/admin/attendee-logistics-tab.tsx";
import { AttendeeOverviewRecordSheet } from "#templates/admin/attendee-overview.tsx";
import {
  attendeeBanner,
  attendeeSummaryRows,
} from "#templates/admin/attendee-page.tsx";
import { AttendeeStockPanel } from "#templates/admin/attendee-stock.tsx";
import type { PaymentRefreshControl } from "#templates/admin/attendees.tsx";
import { isOwnerRole } from "#types";
import {
  canCreateInvoice,
  invoiceCreatePath,
} from "./attendee-invoice-link.ts";
import { attendeeNoteFeature } from "./attendee-notes.ts";

type AttendeePageEntity = CustomerMoneyRecord & {
  readonly paymentMove: PaymentMoveSnapshot | "not_loaded";
};

const refreshPaymentAction = paymentRecoveryAction("refresh-payment");

/** Turn the canonical reference set into one renderable recovery control. */
const paymentRefreshControl = (
  attendeeId: number,
  references: RefundPaymentReferenceSet,
): PaymentRefreshControl => {
  if (references.kind !== "complete") {
    return {
      kind: "unavailable",
      message: refundReferenceProblemMessage(references),
    };
  }
  return references.references.length === 0
    ? { kind: "none" }
    : { kind: "available", url: refreshPaymentAction.url(attendeeId) };
};

/** Payment move state is loaded only for the Actions tab. The core batch
 * already carries the attendee's invoices and outstanding balance. */
const loadAttendeePageEntity = async (
  id: number,
  _session: AuthSession,
  requestedTab: string,
): Promise<AttendeePageEntity | null> => {
  const entity = await loadAttendeeRecord(id, requestedTab);
  if (entity === null) return null;
  const balance = balanceStateOf(entity.attendee);
  return {
    ...entity,
    balance,
    canCreateInvoice: canCreateInvoice({
      balance,
      hasNewInvoice: entity.invoices.some(
        (invoice) => invoice.status === "new",
      ),
    }),
    paymentMove: "not_loaded",
  };
};

type AttendeeActionName = keyof typeof attendeeActions;
type ActionVisibility = NonNullable<ActionDef<AttendeePageEntity>["visible"]>;
const alwaysAllow: ActionVisibility = (): boolean => true;

/** Whether this attendee still has a real booking target. */
const hasBooking = ({ existing }: AttendeePageEntity): boolean =>
  existing.some(({ booking }) => booking.quantity > 0);

/** Gate a rendered link with the same scope schema as its target route. */
const actionWhen =
  (
    action: AttendeeActionName,
    allowed: ActionVisibility = alwaysAllow,
  ): ActionVisibility =>
  (entity, session) =>
    attendeeActions[action].isAvailable(hasBooking(entity)) &&
    allowed(entity, session);

/** Show an owner action for one named durable payment state. The owner gate
 * comes from the action's destination. This keeps only the state check. */
const ownerPaymentStatusWhen =
  (status: PaymentWorkStatus, allowed: ActionVisibility): ActionVisibility =>
  (entity, _session) =>
    entity.paymentMove !== "not_loaded" &&
    entity.paymentMove.work.status === status &&
    allowed(entity, _session);

/** Gate an attendee route on its action scope and durable payment state. */
const ownerPaymentWhen = (
  action: AttendeeActionName,
  status: PaymentWorkStatus,
  allowed: ActionVisibility = alwaysAllow,
): ActionVisibility =>
  actionWhen(action, ownerPaymentStatusWhen(status, allowed));

/** Build one attendee-scoped confirmation action. Its address comes from the
 * destination's declaration over the attendee. */
const attendeeAction = (
  destination: AdminDestinationId,
  config: Omit<ActionDef<AttendeePageEntity>, "destination" | "href">,
): ActionDef<AttendeePageEntity> => ({
  ...config,
  destination,
  href: (entity, ctx) =>
    withReturnUrl(
      adminRecordPath(destination, entity.attendee.id),
      ctx.returnUrl,
    ),
});

/** The Actions tab entries. Each destination's declaration gives the action
 * its audience and its address. `visible` keeps only the data-dependent
 * gates the declaration cannot express. */
const ATTENDEE_ACTIONS: readonly ActionDef<AttendeePageEntity>[] = [
  attendeeAction("attendeeRefund", {
    icon: "credit-card",
    labelKey: "attendee_form.action_refund",
    visible: ownerPaymentWhen("refund", "clear", ({ canRefund }) => canRefund),
  }),
  attendeeAction("attendeePaymentReview", {
    icon: "check",
    labelKey: "attendee_form.action_payment_review",
    visible: ownerPaymentWhen("payment-review", "needs_review"),
  }),
  {
    destination: "privacy",
    href: () => "/admin/privacy#refund-recovery",
    icon: "rotate-ccw",
    labelKey: "attendee_form.action_refund_recovery",
    visible: ownerPaymentStatusWhen("needs_provider_recovery", alwaysAllow),
  },
  attendeeAction("attendeeResend", {
    icon: "rotate-ccw",
    labelKey: "attendee_form.action_resend",
    visible: actionWhen("resend-notification"),
  }),
  {
    destination: "invoiceNew",
    href: ({ attendee }) => invoiceCreatePath(attendee.id),
    icon: "plus",
    labelKey: "invoices.action.create",
    // The Invoices switch, read-only mode, an outstanding balance, and an
    // existing new invoice all decide this, and the Money tab reads the same
    // rule.
    visible: ({ canCreateInvoice }) => canCreateInvoice,
  },
  {
    destination: "sms",
    href: ({ attendee }) =>
      `/admin/sms?listing=${attendee.listing_id}&attendee=${attendee.id}`,
    icon: "arrow-right",
    labelKey: "attendee_form.action_send_text",
    visible: actionWhen("send-text"),
  },
  {
    danger: true,
    destination: "attendeeDelete",
    icon: "trash-2",
    labelKey: "attendee_form.action_delete",
    visible: actionWhen(
      "delete",
      ({ paymentMove }) =>
        paymentMove !== "not_loaded" &&
        paymentMove.admission.delete.kind === "available",
    ),
  },
];

/** Build the Edit tab's form panel from the stored attendee. The POST
 * failure path bypasses this and re-renders the submitted values instead
 * (attendee-form-routes.ts). */
const loadEditPanel = async (entity: CustomerRecord, ctx: PageCtx) => {
  const { attendee, existing } = entity;
  const key = await requireRequestPrivateKey();
  const [renderListings, { header, paths, selection }] = await Promise.all([
    getRenderListings(existing),
    readPage({
      header: attendeeBannerPart(entity, key),
      paths: packagePathsPart(),
      selection: questionsForExistingPart(attendee.id, existing, key),
    }),
  ]);
  const { parsed, hasMixedTimings } = buildEditFormFromAttendee(
    attendee,
    existing,
    renderListings,
    paths,
  );
  const { assigned, ...questions } = selection;
  const details = await buildTemplateData(
    paths,
    parsed,
    { assigned, attendee },
    {
      ...questions,
      hasMixedTimings,
      returnUrl: ctx.query.get("return_url") ?? "",
    },
  );
  return { banner: header.banner, details };
};

type CustomerPanel = {
  banner: {
    notes: SystemNote[];
    statuses: AttendeeStatus[];
    warnings: AttendeePageWarnings;
  };
};

const bannerFor = (
  entity: AttendeePageEntity,
  ctx: PageCtx,
  { banner }: CustomerPanel,
) =>
  attendeeBanner({
    attendee: entity.attendee,
    isOwner: isOwnerRole(ctx.session.adminLevel),
    returnUrl: ctx.returnUrl,
    ...banner,
  });

const customerPanel = <Details>(
  load: (
    entity: AttendeePageEntity,
    ctx: PageCtx,
  ) => Promise<CustomerPanel & { details: Details }>,
  render: (
    details: Details,
    entity: AttendeePageEntity,
    ctx: PageCtx,
  ) => JSX.Element,
) =>
  panelWithBanner({
    banner: bannerFor,
    load,
    render: (entity, ctx, { details }) => render(details, entity, ctx),
  });

const loadOverview = customerPanel(
  loadAttendeeOverview,
  (details, entity, ctx) => {
    const { attendee, existing, bookedListings, invoices, paymentReferences } =
      entity;
    return AttendeeOverviewRecordSheet({
      ...details,
      attendee,
      bookings: bookingsFromExisting(existing, bookedListings),
      isOwner: isOwnerRole(ctx.session.adminLevel),
      paymentRefresh: paymentRefreshControl(attendee.id, paymentReferences),
      ...attendeeSummaryRows({
        allowedDomain: getEffectiveDomain(),
        attendee,
        hasRealLine: hasBooking(entity),
        invoices,
        phonePrefix: settingsRead.phonePrefix,
      }),
    });
  },
);

export const stockPanel =
  (error?: string): SlotLoader<AttendeePageEntity> =>
  async (entity, { query, tabHref }) =>
    AttendeeStockPanel({
      ...(await loadBookingStock(entity, query)),
      error,
      focus: query.has("booking"),
      stockPath: tabHref("stock"),
    });

/** The tabbed attendee page. */
export const attendeePage: EntityPage<AttendeePageEntity> = defineEntityPage({
  banner: async (entity, ctx) =>
    bannerFor(entity, ctx, await loadAttendeeBannerData(entity)),
  destination: "attendee",
  load: loadAttendeePageEntity,
  proseExtra: attendeeNoteFeature.page.noteLinkFor(
    ({ attendee }: AttendeePageEntity) => attendee,
  ),
  tabs: [
    overviewTab(loadOverview),
    {
      intent: "write-form",
      labelKey: "entity.tab.edit",
      loadPanel: customerPanel(loadEditPanel, (data) =>
        AttendeeFormPanel({ data }),
      ),
      slug: "edit",
    },
    {
      intent: "write-form",
      labelKey: "entity.tab.logistics",
      loadPanel: customerPanel(loadAttendeeLogistics, (data) =>
        AttendeeLogisticsPanel({ data }),
      ),
      slug: "logistics",
    },
    panelTab<AttendeePageEntity>(
      "stock",
      "entity.tab.stock",
      stockPanel(),
      () => settingsRead.features.warehouse,
    ),
    {
      labelKey: "entity.tab.ledger",
      loadPanel: customerPanel(loadAttendeeLedger, AttendeeLedgerPanel),
      slug: "ledger",
      visible: (_entity, session) => isOwnerRole(session.adminLevel),
    },
    {
      labelKey: "entity.tab.activity",
      sections: [
        {
          kind: "activity",
          load: ({ attendee }) => loadAttendeeActivity(attendee.id),
        },
      ],
      slug: "activity",
    },
    {
      intent: "write-form",
      labelKey: "entity.tab.actions",
      sections: [
        {
          actions: ATTENDEE_ACTIONS,
          kind: "actions",
          prepare: async (entity) => ({
            ...entity,
            paymentMove: await loadPaymentMoveSnapshot([entity.attendee.id]),
          }),
          titleKey: "entity.tab.actions",
        },
        {
          kind: "custom",
          load: ({ attendee }, ctx) =>
            loadMergePanel(attendee, ctx.query.get("token") ?? ""),
        },
      ],
      slug: "actions",
    },
  ],
  titleOf: ({ attendee }) => attendee.name,
});
