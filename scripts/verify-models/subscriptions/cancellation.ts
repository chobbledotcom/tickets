import { checkoutFacts } from "./cancellation-checkout.ts";
import type {
  CancellationFacts,
  CancellationFault,
} from "./cancellation-facts.ts";
import { guardedWriteFacts, ownerFacts } from "./cancellation-owner.ts";

/** Each fault runs only its own scenario, on a fresh database. */
export const cancellationFacts = async (
  fault: CancellationFault = "none",
): Promise<CancellationFacts> => {
  const owners = await ownerFacts(fault);
  const writes = await guardedWriteFacts(fault);
  const checkouts = await checkoutFacts(fault);
  return { checkouts, owners, writes };
};
