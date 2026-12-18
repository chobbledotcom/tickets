import { stockHoldApi } from "#shared/admin-api-stock-holds.ts";
import {
  hire,
  SAT,
  wireAnswer,
} from "#test/blackbox/stock/allocations/helpers.ts";
import { HOLD_API, holdBody } from "#test/blackbox/stock/holds.ts";

/** Two of the five cables stay on the shelf for one named customer. */
export const heldCables = async () => {
  const room = await hire("Cable hire");
  const item = await room.bulk("CABLE-HOLD", 5);
  const command = holdBody(item, "Sasha Holder", SAT, 2);
  const place = () => room.api.post(HOLD_API, command);
  const placed = wireAnswer(
    await place(),
    stockHoldApi.createResponseSchema,
    201,
  );
  return { command, item, place, placed, room };
};
