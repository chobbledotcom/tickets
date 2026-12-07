import type { CheckoutItem, ModifierSpec } from "#shared/payments.ts";

/** Build a test checkout modifier spec with sensible defaults. */
export const modifier = (
  overrides: Partial<ModifierSpec> = {},
): ModifierSpec => ({
  id: 1,
  kind: "fixed",
  listingIds: null,
  name: "Add-on",
  quantity: 1,
  trigger: "automatic",
  value: 500,
  ...overrides,
});

/** Build a test checkout item with sensible defaults. */
export const item = (overrides: Partial<CheckoutItem> = {}): CheckoutItem => ({
  listingId: 1,
  name: "General",
  quantity: 1,
  slug: "general",
  unitPrice: 1000,
  ...overrides,
});
