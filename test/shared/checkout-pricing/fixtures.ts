import type { ModifierSpec } from "#shared/payments.ts";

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
