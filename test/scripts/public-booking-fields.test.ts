/**
 * The public booking docs and the ticket validator are one fact. The docs
 * list the contact keys a booking body takes. The validator lists the fields
 * a booking form asks for. The two sets must match, so a change on one side
 * cannot leave the docs behind.
 *
 * The docs also list keys that only a booking body takes: `children`, `date`,
 * `quantity`, `customPrice`, and `dayCount`. The validator has no such
 * fields. The docs key `special_instructions` is the form key
 * `specialInstructions`.
 */

import { omit } from "@std/collections";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import * as v from "valibot";
import {
  LISTING_BOOKING_FIELDS,
  ListingBookingBodySchema,
  PACKAGE_BOOKING_FIELDS,
  PackageBookingBodySchema,
} from "#routes/api/request-schemas.ts";
import { storedListingFields } from "#shared/listing-fields.ts";
import { getTicketFields } from "#templates/fields/ticket.ts";
import { CONTACT_FIELDS } from "#types";

/** The documented keys that a booking body takes beyond the contact fields. */
const BOOKING_ONLY_KEYS: Readonly<Record<string, true>> = {
  children: true,
  customPrice: true,
  date: true,
  dayCount: true,
  quantity: true,
};

/** The form field name of one documented contact key. */
const FORM_KEY_OF: Readonly<Record<string, string>> = {
  special_instructions: "specialInstructions",
};

/** The contact keys a documented booking body lists, under form names. */
const documentedContactKeys = (fields: Record<string, unknown>): string[] =>
  Object.keys(fields)
    .filter((key) => BOOKING_ONLY_KEYS[key] !== true)
    .map((key) => FORM_KEY_OF[key] ?? key)
    .sort();

/** The contact field names the ticket validator asks for. Only the required
 *  ones need a documented key. */
const validatorContactKeys = (requiredOnly = false): string[] =>
  getTicketFields(storedListingFields(CONTACT_FIELDS.join(",")), false)
    .filter((field) => !requiredOnly || field.required)
    .map((field) => field.name)
    .sort();

describe("the public booking docs", () => {
  test("document only contact keys the validator accepts", () => {
    const accepted = new Set(validatorContactKeys());

    for (const fields of [LISTING_BOOKING_FIELDS, PACKAGE_BOOKING_FIELDS]) {
      expect(
        documentedContactKeys(fields).filter((key) => !accepted.has(key)),
      ).toEqual([]);
    }
  });

  test("document every contact field the validator can require", () => {
    expect(documentedContactKeys(LISTING_BOOKING_FIELDS)).toEqual(
      validatorContactKeys(true),
    );
    expect(documentedContactKeys(PACKAGE_BOOKING_FIELDS)).toEqual(
      validatorContactKeys(true),
    );
  });
});

/** The documented keys of one booking kind that the route itself requires:
 *  the required keys that the ticket validator does not always ask for. */
const routeRequiredKeys = (
  fields: Record<string, { required?: boolean; value: unknown }>,
): string[] => {
  const validatorRequired = new Set(
    getTicketFields(storedListingFields(""), false)
      .filter((field) => field.required)
      .map((field) => field.name),
  );
  return Object.keys(fields)
    .filter((key) => fields[key]!.required === true)
    .filter((key) => !validatorRequired.has(key))
    .sort();
};

/** The smallest body that both reads accept. */
const SMALLEST_BODY: Readonly<Record<string, unknown>> = { quantity: 1 };

/** The keys whose absence the body read refuses, from the smallest body
 *  that it accepts. */
const readRequiredKeys = (
  fields: Record<string, unknown>,
  schema: v.GenericSchema,
): string[] =>
  Object.keys(fields)
    .filter((key) => !v.is(schema, omit(SMALLEST_BODY, [key])))
    .sort();

describe("the public booking reads", () => {
  test("require exactly the documented keys the validator does not", () => {
    expect(routeRequiredKeys(LISTING_BOOKING_FIELDS)).toEqual(["quantity"]);
    expect(
      readRequiredKeys(LISTING_BOOKING_FIELDS, ListingBookingBodySchema),
    ).toEqual(routeRequiredKeys(LISTING_BOOKING_FIELDS));
    expect(
      readRequiredKeys(PACKAGE_BOOKING_FIELDS, PackageBookingBodySchema),
    ).toEqual(routeRequiredKeys(PACKAGE_BOOKING_FIELDS));
  });
});
