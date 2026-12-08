// effects: pure
/** The package member override rules: what one `packagePrice<id>`,
 *  `packageQty<id>`, or `packageDayPrice<id>Days<n>` field accepts, and the
 *  parse that folds the accepted fields into the member inputs. Pure
 *  data-in/data-out so the coverage run attributes them from one isolate. */

import { t } from "#i18n";
import type { FormParams } from "#shared/form-data.ts";
import { isValidMemberQuantity } from "#shared/groups/package-member-values.ts";
import type { PackageMemberInput } from "#shared/records/group-fields.ts";
import { parseOptionalMinorUnits } from "#shared/validation/money.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import { type DayPrices, MAX_DURATION_DAYS } from "#types";

/** Parse one package-price input to minor units. The form-level validation
 *  ({@link validatePackageMemberForm}) has already refused a non-numeric or
 *  negative value, so only a blank input falls through to `null`. `null` means
 *  "no override", and the listing's own price applies. An explicit `0` is a
 *  real value: the listing is FREE within this package, distinct from "no
 *  override". {@link parseOptionalMinorUnits} is exactly this optional-field
 *  shape (blank ⇒ unset, never a real 0) and enforces the whole-string,
 *  currency-decimal rule. */
const parsePackagePrice = (raw: string): number | null =>
  parseOptionalMinorUnits(raw);

/** Parse one package-quantity input. A blank input is the one legal "no
 *  override" form, and a package always includes at least one of each member.
 *  The form-level validation ({@link validatePackageMemberForm}) refuses a
 *  malformed value first, so a malformed value here throws. */
const parsePackageQuantity = (raw: string): number => {
  if (raw.trim() === "") return 1;
  const quantity = parsePositiveInt(raw);
  if (quantity === null) {
    throw new Error(`Package quantity is not a whole number: ${raw}`);
  }
  return quantity;
};

/** The per-listing `packageDayPrice<listingId>Days<n>` inputs folded into
 * each listing's day-price override map. The form-level validation
 * ({@link validatePackageMemberForm}) has already refused a non-numeric or
 * negative input. A blank input contributes nothing: no override for that
 * span, and the listing keeps its own day price. An explicit `0` makes the
 * span free in this package, matching {@link parsePackagePrice}. */
const parseMemberDayPrices = (
  keys: ReadonlySet<string>,
  form: FormParams,
): Map<number, DayPrices> => {
  const entries = [...keys].flatMap((key) => {
    const match = PACKAGE_DAY_PRICE_KEY.exec(key);
    if (!match) return [];
    const price = parsePackagePrice(form.getString(key));
    return price === null
      ? []
      : [{ day: Number(match[2]), listingId: Number(match[1]), price }];
  });
  const grouped = Map.groupBy(entries, ({ listingId }) => listingId);
  return new Map(
    [...grouped.entries()].map(([listingId, dayEntries]) => [
      listingId,
      Object.fromEntries(dayEntries.map(({ day, price }) => [day, price])),
    ]),
  );
};

// The package-member form fields are dynamic: one price and quantity pair
// per member listing, keyed by listing id. The static form schema cannot
// declare them. The save's form-level validation walks them and refuses the
// first malformed one in plain words. No malformed field can then default
// quietly or drop an override.
const PACKAGE_PRICE_KEY = /^packagePrice(\d+)$/;
const PACKAGE_QTY_KEY = /^packageQty(\d+)$/;
const PACKAGE_DAY_PRICE_KEY = /^packageDayPrice(\d+)Days(\d+)$/;

/** The rule one package day-price field must satisfy. The day count the key
 *  names is a positive safe integer inside the supported booking range, and
 *  the price parses. A day outside the range can never be booked, so its
 *  override is dead data. The API day-price map applies the same rule to its
 *  keys. */
const validMemberDayPrice = (raw: string, key: string): boolean => {
  const day = parsePositiveInt(
    key.slice(key.lastIndexOf("Days") + "Days".length),
  );
  return (
    day !== null && day <= MAX_DURATION_DAYS && parsePackagePrice(raw) !== null
  );
};

/** One member override field family: how to recognise its keys, the rule a
 *  typed value must satisfy, and the message a broken value reports. The
 *  rule sees the whole key. The day-price family checks the day count it
 *  names, the same rule the API day-price map applies to its keys. */
const MEMBER_FORM_FIELDS: readonly {
  key: RegExp;
  message: string;
  valid: (raw: string, key: string) => boolean;
}[] = [
  {
    key: PACKAGE_QTY_KEY,
    message: "error.package_member_quantity",
    valid: (raw) => isValidMemberQuantity(parsePositiveInt(raw)),
  },
  {
    key: PACKAGE_PRICE_KEY,
    message: "error.package_member_price",
    valid: (raw) => parsePackagePrice(raw) !== null,
  },
  {
    key: PACKAGE_DAY_PRICE_KEY,
    message: "error.package_member_day_price",
    valid: validMemberDayPrice,
  },
];

/** The strict form check the package routes run before their parse. Every
 *  packagePrice, packageQty, and packageDayPrice field must hold a
 *  value the member rules accept. Blank stays legal and means "no
 *  override". Returns the first error message, or null. */
export const validatePackageMemberForm = (form: FormParams): string | null => {
  // Turning the package off must always succeed: a malformed leftover member
  // input is about to be discarded, so it cannot block the save.
  if (form.getString("isPackage") !== "1") return null;
  for (const [key, raw] of form.entries()) {
    const field = MEMBER_FORM_FIELDS.find((entry) => entry.key.test(key));
    if (field === undefined) continue;
    if (raw.trim() === "") continue;
    if (!field.valid(raw, key)) return t(field.message);
  }
  return null;
};

/** Fold the accepted member fields into the inputs the save writes. A
 *  listing with a price key but no day-price keys keeps `{}` — the listing's
 *  own prices, overridable later per day. */
export const parsePackageMembers = (form: FormParams): PackageMemberInput[] => {
  const keys = new Set(form.keys());
  const dayPricesByListing = parseMemberDayPrices(keys, form);
  return [...keys].flatMap((key) => {
    const match = PACKAGE_PRICE_KEY.exec(key);
    if (!match) return [];
    const listingId = Number(match[1]);
    const savedDayPrices = dayPricesByListing.get(listingId);
    return [
      {
        dayPrices: savedDayPrices === undefined ? {} : savedDayPrices,
        listingId,
        price: parsePackagePrice(form.getString(key)),
        quantity: parsePackageQuantity(
          form.getString(`packageQty${listingId}`),
        ),
      },
    ];
  });
};
