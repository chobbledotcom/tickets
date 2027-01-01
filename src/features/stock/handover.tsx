// effects: pure
/** Order-level handover readiness summary and blocker details. */

import { mapNotNullish } from "#fp";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface/index.ts";
import {
  type CheckoutBlocker,
  type HandoverView,
  MAX_BLOCKER_LINKS,
} from "#shared/stock/handover.ts";
import { ShortDate } from "#templates/components/dates.tsx";

const STATUS_KEYS = {
  blocked: "stock.handover.blocked",
  out: "stock.booking.out",
  partial: "stock.handover.partial",
  ready: "stock.handover.ready",
} as const satisfies Record<NonNullable<HandoverView["status"]>, string>;

const BLOCKER_KEYS = {
  claimed: "stock.handover.blocker_claimed",
  ended: "stock.handover.blocker_ended",
  out: "stock.handover.blocker_out",
  unavailable: "stock.handover.blocker_unavailable",
} as const satisfies Record<CheckoutBlocker["reason"], string>;

const blockerText = (blocker: CheckoutBlocker) => {
  const text = t(BLOCKER_KEYS[blocker.reason], { sku: blocker.sku });
  return "day" in blocker ? (
    <>
      {text} <ShortDate date={blocker.day} />.
    </>
  ) : (
    text
  );
};

const BlockerLinks = ({
  attendeeIds,
  blockerNames,
  currentAttendeeId,
}: {
  readonly attendeeIds: readonly number[];
  readonly blockerNames: ReadonlyMap<number, string>;
  readonly currentAttendeeId: number;
}) => {
  const externalIds = attendeeIds.filter((id) => id !== currentAttendeeId);
  const shown = mapNotNullish((id: number) => {
    const name = blockerNames.get(id);
    return name ? { id, name } : null;
  })(externalIds.slice(0, MAX_BLOCKER_LINKS));
  const overflow = externalIds.length - MAX_BLOCKER_LINKS;
  if (!shown.length && overflow <= 0) return null;
  return (
    <>
      {" ("}
      {shown.map(({ id, name }, index) => (
        <>
          {index > 0 ? ", " : ""}
          <a href={adminPath("attendeeStock", { attendeeId: id })}>{name}</a>
        </>
      ))}
      {overflow > 0 && (
        <>
          {shown.length > 0 ? ", " : ""}
          {t("stock.handover.more_orders", { count: overflow })}
        </>
      )}
      {")"}
    </>
  );
};

/** Summarize handover status, blockers, and remaining reserved items. */
export const HandoverSummary = ({
  blockerNames,
  currentAttendeeId,
  handover,
  showOrders = true,
}: {
  readonly blockerNames: ReadonlyMap<number, string>;
  readonly currentAttendeeId: number;
  readonly handover: HandoverView;
  readonly showOrders?: boolean;
}): JSX.Element | null => {
  const { blockers, reservations, status, unassigned } = handover;
  if (status === null) return null;
  return (
    <div class="handover-summary">
      <p>
        <strong>{t(STATUS_KEYS[status])}</strong>
      </p>
      {unassigned && <p>{t("stock.handover.unassigned")}</p>}
      {blockers.map((blocker) => (
        <p class="danger-text">
          {blockerText(blocker)}
          {showOrders && "attendeeIds" in blocker && (
            <BlockerLinks
              attendeeIds={blocker.attendeeIds}
              blockerNames={blockerNames}
              currentAttendeeId={currentAttendeeId}
            />
          )}
        </p>
      ))}
      {status === "partial" && reservations.length > 0 && (
        <ul class="small">
          {reservations.map(({ quantity, sku }) => (
            <li>{t("stock.handover.remaining", { count: quantity, sku })}</li>
          ))}
        </ul>
      )}
    </div>
  );
};
