/**
 * The tabbed /admin/attendees/:id entity page. The banner (status + notes) is
 * visible on every tab, because a system-note alert must never hide behind one.
 * Submit handlers live in attendee-form-routes.ts, loaders in
 * attendee-page-data.ts.
 */

import { combinePageParts } from "#db/fill-together.ts";
import { packagePathsPart } from "#db/groups.ts";
import {
  type PaymentMoveSnapshot,
  paymentMovePart,
} from "#db/payment-admit-move.ts";
import type { RefundPaymentReferenceSet } from "#db/payment-references.ts";
import { settingsRead } from "#db/settings/read.ts";
import { bookingsFromExisting } from "#features/admin/attendee-form-dates.ts";
import {
  attendeeLedgerPart,
  type CustomerMoneyRecord,
} from "#features/admin/attendee-ledger-panel.ts";
import {
  attendeeEntityPart,
  attendeeOverviewPart,
} from "#features/admin/attendee-overview-data.ts";
import {
  buildEditFormFromAttendee,
  buildTemplateDataPart,
  getRenderListings,
} from "#features/admin/attendee-page-data.ts";
import {
  activityPanel,
  customerBannerPart,
  stockPanel,
} from "#features/admin/attendee-panels.ts";
import { questionsForAttendeePart } from "#features/admin/attendee-questions.ts";
import { mergePanelPart } from "#features/admin/attendees-merge-preview.ts";
import {
  attendeeActions,
  paymentRecoveryAction,
} from "#features/admin/attendees-route-helpers.ts";
import {
  type ActionDef,
  actionSection,
  defineEntityPage,
  type EntityPage,
  overviewTab,
  postPanelPart,
  twoStagePanelPart,
} from "#features/admin/entity-pages.ts";
import { panelTab } from "#features/admin/entity-write-tab.ts";
import { invoiceCreatePath } from "#features/invoices/attendee-link.ts";
import {
  logisticsTabPartFor,
  type SubmittedLogistics,
} from "#features/logistics/attendee-tab.ts";
import { AttendeeLogisticsPanel } from "#features/logistics/attendee-tab-template.tsx";
import { refundReferenceProblemMessage } from "#features/refunds/readiness-problem.ts";
import { identity } from "#fp";
import type { PaymentWorkStatus } from "#payment/admit-move.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { adminRecordPath } from "#shared/admin-surface.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { withReturnUrl } from "#shared/return-url-field.tsx";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import type { AttendeeFormTemplateData } from "#templates/admin/attendee-form/types.ts";
import { AttendeeFormPanel } from "#templates/admin/attendee-form.tsx";
import { AttendeeLedgerPanel } from "#templates/admin/attendee-ledger-panel.tsx";
import { AttendeeOverviewRecordSheet } from "#templates/admin/attendee-overview.tsx";
import { attendeeSummaryRows } from "#templates/admin/attendee-page.tsx";
import type { PaymentRefreshControl } from "#templates/admin/attendees.tsx";
import { isOwnerRole } from "#types";
import { attendeeNoteFeature } from "./attendee-notes.ts";

type ActionCustomer = CustomerMoneyRecord & {
  readonly paymentMove: PaymentMoveSnapshot;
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

type AttendeeActionName = keyof typeof attendeeActions;
type ActionVisibility = NonNullable<ActionDef<ActionCustomer>["visible"]>;
const alwaysAllow: ActionVisibility = (): boolean => true;

/** Whether this attendee still has a real booking target. */
const hasBooking = ({ existing }: CustomerMoneyRecord): boolean =>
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
    entity.paymentMove.work.status === status && allowed(entity, _session);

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
  config: Omit<ActionDef<ActionCustomer>, "destination" | "href">,
): ActionDef<ActionCustomer> => ({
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
const ATTENDEE_ACTIONS: readonly ActionDef<ActionCustomer>[] = [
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
      ({ paymentMove }) => paymentMove.admission.delete.kind === "available",
    ),
  },
];

const editPanel = twoStagePanelPart({
  render: (data: AttendeeFormTemplateData) => AttendeeFormPanel({ data }),
  stage1: async (id: number) => {
    const key = await requireRequestPrivateKey();
    return combinePageParts(
      {
        paths: packagePathsPart(),
        selection: questionsForAttendeePart(id, key),
      },
      identity,
    );
  },
  stage2: async (entity: CustomerMoneyRecord, ctx, { paths, selection }) => {
    const { attendee, existing } = entity;
    const renderListings = await getRenderListings(existing);
    const { parsed, hasMixedTimings } = buildEditFormFromAttendee(
      attendee,
      existing,
      renderListings,
      paths,
    );
    const { assigned, ...questions } = selection;
    return buildTemplateDataPart({
      opts: {
        ...questions,
        hasMixedTimings,
        returnUrl: ctx.query.get("return_url") ?? "",
      },
      parsed,
      paths,
      stored: { assigned, attendee },
    });
  },
});

const overviewPanel = postPanelPart(
  attendeeOverviewPart,
  (details, entity: CustomerMoneyRecord, ctx) => {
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

export const logisticsPanel = (submitted?: SubmittedLogistics) =>
  postPanelPart(
    (entity: CustomerMoneyRecord) => logisticsTabPartFor(entity, submitted),
    (data) => AttendeeLogisticsPanel({ data }),
  );

const actionsPanel = postPanelPart(
  (entity: CustomerMoneyRecord, ctx) =>
    combinePageParts(
      {
        merge: mergePanelPart(
          entity.attendee,
          entity.existing,
          ctx.query.get("token"),
        ),
        paymentMove: paymentMovePart([entity.attendee.id]),
      },
      identity,
    ),
  ({ merge, paymentMove }, entity: CustomerMoneyRecord, ctx) => [
    actionSection(ATTENDEE_ACTIONS, "entity.tab.actions", {
      ctx,
      entity: { ...entity, paymentMove },
      recordId: entity.attendee.id,
    }),
    { html: merge, kind: "custom" },
  ],
);

/** The tabbed attendee page. */
export const attendeePage: EntityPage<CustomerMoneyRecord> = defineEntityPage({
  destination: "attendee",
  entityPart: attendeeEntityPart,
  postBannerPart: customerBannerPart,
  proseExtra: attendeeNoteFeature.page.noteLinkFor(
    ({ attendee }: CustomerMoneyRecord) => attendee,
  ),
  tabs: [
    overviewTab(overviewPanel),
    {
      intent: "write-form",
      labelKey: "entity.tab.edit",
      ...editPanel,
      slug: "edit",
    },
    {
      intent: "write-form",
      labelKey: "entity.tab.logistics",
      ...logisticsPanel(),
      slug: "logistics",
    },
    panelTab<CustomerMoneyRecord>("stock", "entity.tab.stock", stockPanel(), {
      visibleWhen: () => settingsRead.features.warehouse,
    }),
    {
      labelKey: "entity.tab.ledger",
      ...postPanelPart(attendeeLedgerPart, AttendeeLedgerPanel),
      slug: "ledger",
      visibleWhen: (session) => isOwnerRole(session.adminLevel),
    },
    {
      labelKey: "entity.tab.activity",
      ...activityPanel,
      slug: "activity",
    },
    {
      intent: "write-form",
      labelKey: "entity.tab.actions",
      ...actionsPanel,
      slug: "actions",
    },
  ],
  titleOf: ({ attendee }) => attendee.name,
});
