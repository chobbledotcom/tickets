/** Settling the pending-notification flags one registration send owns:
 * which sides it queues, and the flag writes its outcomes earn. */

import {
  type ClaimedNotificationSide,
  clearPendingFlagStatement,
  restorePendingFlagStatement,
} from "#db/attendees/notification-flags.ts";
import { executeBatch } from "#db/client.ts";
import {
  PENDING_NOTIFICATION_SIDES,
  type PendingNotificationSide,
} from "#shared/attendees/notification-flags.ts";
import { bindFirst } from "#shared/fp/bind.ts";
import { ErrorCode, logError } from "#shared/logger/index.ts";

/** The outstanding sides a recovery claimed. */
type RecoveredSides = readonly ClaimedNotificationSide[] | undefined;

/** The sides a press chose on the manual re-send. Absent on every other
 * path, where the send decides its sides itself. */
export type ChosenSides = Record<PendingNotificationSide, boolean>;

/** Whether a send owns this side's flag. Outside a recovery the send owns
 * every side. A recovery owns only the sides it claimed. */
export const sideClaimed = (
  recovered: RecoveredSides,
  side: PendingNotificationSide,
): boolean =>
  recovered === undefined || recovered.some((one) => one.side === side);

/** Which sides a send queues. A recovery queues only the sides it claimed.
 * Every other path queues both. A press that chose its sides queues exactly
 * the chosen ones. The choice decides what goes out. The claimed sides it
 * holds decide what the send settles. */
export const sideSelected = (
  recovered: RecoveredSides,
  chosen: ChosenSides | undefined,
): ((side: PendingNotificationSide) => boolean) =>
  chosen === undefined
    ? bindFirst(sideClaimed)(recovered)
    : (side) => chosen[side];

/** Write the flags one flag-owning send earned. A side whose send cleared
 * writes a clear. When a claim ran, a clear needs the claim. A forced side
 * the claim never held settles nothing: a refused claim's restore can raise
 * that flag for its own recovery. A claimed side whose send did not clear
 * writes its captured value back, so the release keeps the badge's own
 * colour. Outside a recovery no claim captured a value, so nothing
 * restores. A failed settle batch only logs, so the send's own report
 * stands. */
export const settleFlagOwningSend = async (
  clearPendingFlagsFor: readonly number[],
  cleared: readonly PendingNotificationSide[],
  recovered: RecoveredSides,
): Promise<void> => {
  const clears = PENDING_NOTIFICATION_SIDES.filter(
    (side) => cleared.includes(side) && sideClaimed(recovered, side),
  ).map((side) => clearPendingFlagStatement(side, clearPendingFlagsFor));
  const restores = (recovered ?? [])
    .filter(({ side }) => !cleared.includes(side))
    .map(({ previous, side }) =>
      restorePendingFlagStatement(side, clearPendingFlagsFor, previous),
    );
  const statements = [...clears, ...restores];
  if (statements.length > 0) {
    await executeBatch(statements).catch(async (error) => {
      await logError({
        code: ErrorCode.DB_QUERY,
        detail: `The pending-flag settle batch failed: ${String(error)}`,
      });
      // The batch is one transaction, and none of its writes landed. A
      // claimed side that did not clear is still zero and hides its owed
      // send. Give each restore its own write. One refused value's
      // failure then does not hide the others. A restore that still fails
      // is logged with its side. That flag stays zero until the admin
      // investigates the logged incident.
      for (const restore of restores) {
        await executeBatch([restore]).catch(async (restoreError) => {
          await logError({
            code: ErrorCode.DB_QUERY,
            detail: `A pending-flag restore was still refused and its owed send stays hidden: ${String(restoreError)}`,
          });
        });
      }
    });
  }
};
