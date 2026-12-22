import { checkoutFacts } from "./cancellation-checkout.ts";
import type { CancellationFacts } from "./cancellation-facts.ts";
import { guardedWriteFacts, ownerFacts } from "./cancellation-owner.ts";

export const cancellationFacts = async (): Promise<CancellationFacts> => ({
  checkouts: await checkoutFacts(),
  owners: await ownerFacts(),
  writes: await guardedWriteFacts(),
});
