// effects: pure
import type { ProviderRead } from "#payment/provider-read.ts";
import type { GetSquareClient } from "./client.ts";
import { readSquareById } from "./outcomes.ts";
import type { SquareOrder } from "./wire.ts";

/** Read one Square order without confusing absence and failure. The answer is
 * already checked where it arrived, so only the order's own identity is left
 * to judge. */
/* jscpd:ignore-start -- thin readSquareById specialization */
export const readSquareOrder = (
  getClient: GetSquareClient,
  orderId: string,
): Promise<ProviderRead<SquareOrder>> =>
  readSquareById(
    getClient,
    orderId,
    async (square) => (await square.orders.get({ orderId })).order,
    (order) => order.id,
  );
/* jscpd:ignore-end */
