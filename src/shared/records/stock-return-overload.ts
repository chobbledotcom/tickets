// effects: pure
/** Translated notices for warehouse bins pushed over limit by a stock return. */

import { compact } from "#fp";
import { t } from "#i18n";
import type { ReturnLocationOverload } from "#shared/stock/allocations/return-overload.ts";
import { formatVolumeCm3, formatWeightG } from "#shared/stock/format.ts";

const overloadDetailsOf = (overload: ReturnLocationOverload): string => {
  const { volumeCm3, weightG } = overload.capacity;
  return compact([
    weightG.overloaded && weightG.max !== null
      ? t("stock.scanner.weight_over", {
          max: formatWeightG(weightG.max),
          projected: formatWeightG(weightG.used),
        })
      : null,
    volumeCm3.overloaded && volumeCm3.max !== null
      ? t("stock.scanner.volume_over", {
          max: formatVolumeCm3(volumeCm3.max),
          projected: formatVolumeCm3(volumeCm3.used),
        })
      : null,
  ]).join(", ");
};

const unmeasuredCountOf = ({ capacity }: ReturnLocationOverload): number =>
  Math.max(
    capacity.weightG.overloaded ? capacity.weightG.unmeasuredItems : 0,
    capacity.volumeCm3.overloaded ? capacity.volumeCm3.unmeasuredItems : 0,
  );

/** Format a human-readable notice listing every bin a return pushed over limit. */
export const formatReturnLocationOverloads = (
  overloads: readonly ReturnLocationOverload[],
): string =>
  overloads
    .map((overload) => {
      const details = overloadDetailsOf(overload);
      const unmeasured = unmeasuredCountOf(overload);
      return unmeasured > 0
        ? t("stock.allocation.warning.return_overload_unmeasured", {
            details,
            path: overload.locationPath,
            unmeasured,
          })
        : t("stock.allocation.warning.return_overload", {
            details,
            path: overload.locationPath,
          });
    })
    .join(" ");
