/** Each customer tab can share its first read with the status, notes and warnings. */

import { attendeeActivityPart } from "#db/activity-log.ts";
import { bookingStockPart } from "#db/stock/booking-stock.ts";
import type { CustomerMoneyRecord } from "#features/admin/attendee-ledger-panel.ts";
import {
  loadAttendeeBannerData,
  readWithBanner,
} from "#features/admin/attendee-overview-data.ts";
import {
  type PageCtx,
  type PanelBody,
  panelWithBanner,
} from "#features/admin/entity-pages.ts";
import { ActivityLogTable } from "#templates/admin/activity-log.tsx";
import { attendeeBanner } from "#templates/admin/attendee-page.tsx";
import { AttendeeStockPanel } from "#templates/admin/attendee-stock.tsx";
import { isOwnerRole } from "#types";

type CustomerPanel = Pick<
  Awaited<ReturnType<typeof loadAttendeeBannerData>>,
  "banner"
>;

const bannerFor = (
  entity: CustomerMoneyRecord,
  ctx: PageCtx,
  { banner }: CustomerPanel,
) =>
  attendeeBanner({
    attendee: entity.attendee,
    isOwner: isOwnerRole(ctx.session.adminLevel),
    returnUrl: ctx.returnUrl,
    ...banner,
  });

/** A submitted form can replace the panel without a new read for its fields. */
export const customerBanner = async (
  entity: CustomerMoneyRecord,
  ctx: PageCtx,
) => bannerFor(entity, ctx, await loadAttendeeBannerData(entity));

export const customerPanel = <Details>(
  load: (
    entity: CustomerMoneyRecord,
    ctx: PageCtx,
  ) => Promise<CustomerPanel & { details: Details }>,
  render: (
    details: Details,
    entity: CustomerMoneyRecord,
    ctx: PageCtx,
  ) => PanelBody,
) =>
  panelWithBanner({
    banner: bannerFor,
    load,
    render: (entity, ctx, { details }) => render(details, entity, ctx),
  });

const ATTENDEE_LOG_LIMIT = 1000;

export const activityPanel = customerPanel(
  (entity) =>
    readWithBanner(
      entity,
      attendeeActivityPart(entity.attendee.id, ATTENDEE_LOG_LIMIT),
    ),
  (entries) => ActivityLogTable({ entries }),
);

const stockData = async (entity: CustomerMoneyRecord, { query }: PageCtx) =>
  readWithBanner(entity, await bookingStockPart(entity, query));

export const stockPanel = (error?: string) => ({
  loadPanel: customerPanel(stockData, (details, entity, { query, tabHref }) =>
    AttendeeStockPanel({
      ...details,
      attendeeId: entity.attendee.id,
      error,
      focus: query.has("booking"),
      stockPath: tabHref("stock"),
    }),
  ),
});
