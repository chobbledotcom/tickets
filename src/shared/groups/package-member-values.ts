// effects: pure
/** The value rules for a package member's price and quantity. */

/** A non-negative whole minor-unit amount. */
const isWholeAmount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** `null` uses the listing price. `0` makes the member free. A positive whole
 *  minor-unit amount overrides it. */
export const isValidMemberPrice = (value: unknown): value is number | null =>
  value === null || isWholeAmount(value);

/** The units one package grants of this member: a whole number of at least
 *  one. */
export const isValidMemberQuantity = (value: unknown): value is number =>
  isWholeAmount(value) && value >= 1;
