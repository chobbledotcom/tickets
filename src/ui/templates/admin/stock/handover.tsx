// effects: pure
import type { OrderStockLine } from "#db/stock/allocations/handover.ts";
import { t } from "#i18n";
import {
  type HandoverView,
  handoverFor,
} from "#shared/stock/allocations/handover.ts";
import { attendeeStockHref } from "#templates/admin/stock/shared.tsx";

/* jscpd:ignore-start -- static data, not code */
const STATUS_KEYS = {
  blocked: "stock.handover.blocked",
  out: "stock.allocation_status.checked_out",
  partial: "stock.handover.partial",
  ready: "stock.handover.ready",
} as const satisfies Record<NonNullable<HandoverView["status"]>, string>;

const BLOCKER_KEYS = {
  claimed: "stock.handover.claimed",
  out: "stock.handover.out",
  unavailable: "stock.handover.unavailable",
} as const satisfies Record<HandoverView["blockers"][number]["reason"], string>;
/* jscpd:ignore-end */

export const Handover = ({
  lines,
  showOrders,
}: {
  readonly lines: readonly OrderStockLine[];
  readonly showOrders: boolean;
}): JSX.Element | null => {
  const { blockers, reservations, status, unassigned } = handoverFor(lines);
  if (status === null) return null;
  return (
    <>
      <p>
        <strong>{t(STATUS_KEYS[status])}</strong>
      </p>
      {unassigned && <p>{t("stock.handover.unassigned")}</p>}
      {blockers.map(({ attendeeIds, day, reason, sku }) => (
        <p class="danger-text">
          {t(BLOCKER_KEYS[reason], { day, sku })}
          {showOrders &&
            attendeeIds.map((id) => (
              <>
                {" "}
                <a href={attendeeStockHref(id)}>
                  {t("stock.handover.other_order", { id })}
                </a>
              </>
            ))}
        </p>
      ))}
      {status === "partial" &&
        reservations.map(({ quantity, sku }) => (
          <p>{t("stock.handover.remaining", { count: quantity, sku })}</p>
        ))}
    </>
  );
};

export const OrderCoverage = ({ line }: { readonly line: OrderStockLine }) => (
  <>
    {line.refunded && <p class="danger-text">{t("stock.handover.refunded")}</p>}
    {line.overdue && <p class="danger-text">{t("stock.handover.overdue")}</p>}
    {line.requirements.length > 0 && (
      <ul>
        {line.requirements.map(({ allocated, name, required }) => (
          <li>
            {t("stock.allocation.requirement_progress", {
              allocated,
              name,
              required,
            })}
          </li>
        ))}
      </ul>
    )}
    {line.minimumKit && <p class="small">{t("stock.handover.minimum_kit")}</p>}
    {line.extras.map(({ count, sku }) => (
      <p>{t("stock.handover.extra", { count, sku })}</p>
    ))}
  </>
);
