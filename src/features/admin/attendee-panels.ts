/** Each customer tab shares Stage 2 with the status, notes and warnings. */

import { attendeeActivityPart } from "#db/activity-log.ts";
import { projectPart } from "#db/fill-together.ts";
import { bookingStockPart } from "#db/stock/booking-stock.ts";
import type { CustomerMoneyRecord } from "#features/admin/attendee-ledger-panel.ts";
import { attendeeBannerPart } from "#features/admin/attendee-overview-data.ts";
import {
  type PageCtx,
  type PanelBody,
  type PostBannerPart,
  type PostPartFactory,
  postPanelPart,
} from "#features/admin/entity-pages.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { ActivityLogTable } from "#templates/admin/activity-log.tsx";
import { attendeeBanner } from "#templates/admin/attendee-page.tsx";
import { AttendeeStockPanel } from "#templates/admin/attendee-stock.tsx";
import { isOwnerRole } from "#types";

/** Stage 2 banner part batched with the active attendee tab's `afterPart`. */
export const customerBannerPart: PostBannerPart<CustomerMoneyRecord> = async (
  entity,
  ctx,
) =>
  projectPart(
    attendeeBannerPart(entity, await requireRequestPrivateKey()),
    (banner) =>
      attendeeBanner({
        attendee: entity.attendee,
        isOwner: isOwnerRole(ctx.session.adminLevel),
        returnUrl: ctx.returnUrl,
        ...banner,
      }),
  );

const ATTENDEE_LOG_LIMIT = 1000;

const customerPanel = <Data>(
  part: PostPartFactory<CustomerMoneyRecord, Data>,
  render: (
    data: Data,
    entity: CustomerMoneyRecord,
    ctx: PageCtx,
  ) => PanelBody | Promise<PanelBody>,
) => postPanelPart(part, render);

export const activityPanel = customerPanel(
  (entity) => attendeeActivityPart(entity.attendee.id, ATTENDEE_LOG_LIMIT),
  (entries) => ActivityLogTable({ entries }),
);

export const stockPanel = (error?: string) =>
  customerPanel(
    (entity, { query }) => bookingStockPart(entity, query),
    (details, entity, { query, tabHref }) =>
      AttendeeStockPanel({
        ...details,
        attendeeId: entity.attendee.id,
        error,
        focus: query.has("booking"),
        stockPath: tabHref("stock"),
      }),
  );
