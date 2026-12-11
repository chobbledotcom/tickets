import { requireValue } from "#shared/required-value.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import type { SelectedForm } from "#test-utils/test-browser/pressing.ts";
import type { TestBrowser } from "#test-utils/test-browser.ts";
import type { RefundProviderScript } from "./provider-script.ts";
import type { RefundWindows } from "./windows.ts";

/** One paid booking made through the public page in a refund-safety story. */
export interface SafetyBooking {
  readonly amount: number;
  readonly attendeeId: number;
  readonly listingId: number;
  readonly paymentReference: string;
  readonly sessionId: string;
  readonly who: string;
}

/** A rendered owner-only form kept before another account tries its address. */
export interface SavedOwnerForm {
  readonly attendeeId: number;
  readonly selected: SelectedForm;
  readonly values: Record<string, string>;
}

export type SavedOwnerFormKind = "provider-recovery" | "refund" | "review";

/** State shared only by the high-risk refund stories. */
export interface RefundSafetyState {
  readonly bookings: Map<string, SafetyBooking>;
  manager?: TestBrowser;
  managerAnswer?: number;
  moneyFault?: { restore(): Promise<void> };
  ownerCase?: {
    readonly id: number;
    readonly reference: string;
    readonly systemTime: number;
  };
  ownerContactCount: number;
  provider?: RefundProviderScript;
  readonly savedOwnerForms: Map<SavedOwnerFormKind, SavedOwnerForm>;
  windows?: RefundWindows;
}

/** The safety story's state, made on first use and kept as one coherent value. */
export const refundSafety = (world: TicketsWorld): RefundSafetyState => {
  if (world.refundSafety === undefined) {
    world.refundSafety = {
      bookings: new Map(),
      ownerContactCount: 0,
      savedOwnerForms: new Map(),
    };
  }
  return world.refundSafety;
};

/** The paid booking a story made for one named person. */
export const safetyBooking = (
  world: TicketsWorld,
  who: string,
): SafetyBooking =>
  requireValue(
    refundSafety(world).bookings.get(who),
    `The story has no paid booking for ${who}`,
  );

/** The provider script installed for this story. */
export const safetyProvider = (world: TicketsWorld): RefundProviderScript =>
  requireValue(
    refundSafety(world).provider,
    "The story has no refund provider script",
  );
