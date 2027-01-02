// effects: pure
import * as v from "valibot";
import type { ValueForm } from "#shared/admin-api-example/field-docs.ts";
import { listOfObjects, TEXT } from "#shared/admin-api-example/value-forms.ts";
import { fieldViews } from "#shared/rest/api-body-fields.ts";
import { parseDateString } from "#shared/validation/date-string.ts";
import { NonNegativeNumberSchema } from "#shared/validation/number.ts";
import { NonEmptyTextSchema } from "#shared/validation/string.ts";

/**
 * The public JSON API's booking bodies. One table for each booking kind
 * declares every body key once. The docs page reads its value form. The route
 * reads the key through its `read` schema. The docs therefore cannot list a
 * key that the route does not read.
 */

const QUANTITY_FORMAT = "Quantity must be a whole number of 1 or more";

/** A positive safe integer sent as a JSON number or as its digits ("2"). A
 *  number reads through its digits too, so `1.5` and `1e21` are refused. */
export const ApiQuantitySchema: v.GenericSchema<number | string, number> =
  v.pipe(
    v.union([v.number(), v.string()], QUANTITY_FORMAT),
    v.transform(String),
    v.trim(),
    v.digits(QUANTITY_FORMAT),
    v.transform(Number),
    v.safeInteger(QUANTITY_FORMAT),
    v.minValue(1, "Quantity must be at least 1"),
  );

/** One `children` entry of a booking body. A NaN or negative `customPrice` is
 *  a parse error, never a stored price. */
const childSelectionEntries = {
  customPrice: v.optional(NonNegativeNumberSchema),
  quantity: ApiQuantitySchema,
  slug: NonEmptyTextSchema,
};

export type ApiChildSelection = {
  customPrice?: number | undefined;
  quantity: number;
  slug: string;
};

/** A package entry also names `parent`, the member that it chooses an add-on
 *  for. */
const packageChildEntries = {
  ...childSelectionEntries,
  parent: NonEmptyTextSchema,
};

type PackageChildSelection = ApiChildSelection & { parent: string };

/** A `children` list whose entries carry these keys. An absent list is an
 *  empty selection: the fold auto-fills a sole child, or refuses a parent
 *  that needs more. */
const childrenListSchema = <Entries extends v.ObjectEntries>(
  entries: Entries,
) => v.nullish(v.array(v.object(entries)), []);

export const PackageChildrenSchema: v.GenericSchema<
  unknown,
  PackageChildSelection[]
> = childrenListSchema(packageChildEntries);

/** The value `schema` reads, or null when the value is unusable. The route
 *  decides whether a null matters: a listing without dates ignores `date`. */
const unusableAsNull = <Schema extends v.GenericSchema>(
  schema: Schema,
): v.GenericSchema<unknown, v.InferOutput<Schema> | null> =>
  v.fallback(
    v.pipe(
      schema,
      v.transform(
        (value: v.InferOutput<Schema>): v.InferOutput<Schema> | null => value,
      ),
    ),
    null,
  );

/** A key that the route keeps as sent. A later read judges its value: the
 *  ticket validator, the pay-more price, or the day count. */
const AS_SENT = v.optional(v.unknown());

/** One booking body key: its documented form and the route's read. */
type BookingField = {
  read: v.GenericSchema;
  required?: boolean;
  value: ValueForm;
};

const optionalContactString = (field: string) =>
  v.nullish(v.string(`${field} must be text`));

/** The keys both booking bodies take. The listing's contact setting decides
 *  which of the four contact keys it must carry, beside the name. A listing
 *  booked per date also needs `date`. */
const PUBLIC_BOOKING_FIELDS = {
  address: { read: optionalContactString("address"), value: TEXT },
  date: {
    read: unusableAsNull(v.pipe(v.string(), v.transform(parseDateString))),
    value: { form: "date" },
  },
  email: { read: optionalContactString("email"), value: TEXT },
  name: {
    read: optionalContactString("name"),
    required: true,
    value: TEXT,
  },
  phone: { read: optionalContactString("phone"), value: TEXT },
  quantity: {
    read: ApiQuantitySchema,
    required: true,
    value: { form: "whole_number", min: 1 },
  },
  special_instructions: {
    read: optionalContactString("special_instructions"),
    value: TEXT,
  },
} as const satisfies Record<string, BookingField>;

/** The `children` key of a booking kind whose entries carry these keys. */
const childrenField = <Entries extends v.ObjectEntries>(entries: Entries) => ({
  read: unusableAsNull(childrenListSchema(entries)),
  value: listOfObjects(Object.keys(entries).toSorted()),
});

/** The body keys of POST /api/listings/:slug/book. A pay-more listing takes
 *  `customPrice`, a price in minor units. */
export const LISTING_BOOKING_FIELDS = {
  ...PUBLIC_BOOKING_FIELDS,
  children: childrenField(childSelectionEntries),
  customPrice: { read: AS_SENT, value: { form: "price" } },
} as const satisfies Record<string, BookingField>;

/** The body keys of POST /api/packages/:slug/book. A bundle with customisable
 *  days takes `dayCount`. Each `children` entry names its `parent` member. */
export const PACKAGE_BOOKING_FIELDS = {
  ...PUBLIC_BOOKING_FIELDS,
  children: childrenField(packageChildEntries),
  dayCount: { read: AS_SENT, value: { form: "whole_number", min: 1 } },
} as const satisfies Record<string, BookingField>;

/** `quantity` is the one key that a read requires. A missing key is the only
 *  refusal that the object raises, because the route reads only records.
 *  Keys outside the table stay in the body as sent. */
const QUANTITY_REQUIRED = "Quantity is required";

export const ListingBookingBodySchema = v.looseObject(
  fieldViews(LISTING_BOOKING_FIELDS, "read"),
  QUANTITY_REQUIRED,
);

export const PackageBookingBodySchema = v.looseObject(
  fieldViews(PACKAGE_BOOKING_FIELDS, "read"),
  QUANTITY_REQUIRED,
);

/**
 * @unread-fields dynamic-read: validateApiContact reads each required contact
 *   key from the body by ContactInfoKey name.
 */
export type ListingBookingBody = v.InferOutput<typeof ListingBookingBodySchema>;

/**
 * @unread-fields dynamic-read: validateApiContact reads each required contact
 *   key from the body by ContactInfoKey name.
 */
export type PackageBookingBody = v.InferOutput<typeof PackageBookingBodySchema>;
