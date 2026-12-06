import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { ensureMessageGroups } from "#i18n";
import { VALID_DAY_NAMES } from "#shared/day-names.ts";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import {
  buildDescriptionField,
  buildHiddenField,
  getSlugField,
  getUsernameFieldBase,
  PHONE_FIELD_LENGTH,
  slugFieldBase,
  validateAddress,
  validateBookableDays,
  validateDate,
  validateDatetime,
  validateDescription,
  validateEmail,
  validateHttpsDomainUrl,
  validateListingFields,
  validateName,
  validateNonNegativePrice,
  validatePhone,
  validateSpecialInstructions,
  validateUpdateTier,
  validateUsername,
  validateWholeNumber,
} from "#templates/fields/validators.ts";

/** A validator accepts a value when it returns exactly `null` (not `undefined`,
 *  which a `return null -> return undefined` mutant would produce). */
const expectAccepts = (validate: (v: string) => string | null, value: string) =>
  expect(validate(value)).toBeNull();

/** A validator rejects a value when it returns a non-empty error message. */
const expectRejects = (
  validate: (v: string) => string | null,
  value: string,
) => {
  const result = validate(value);
  expect(typeof result).toBe("string");
  expect(result).not.toBe("");
};

describe("fields validators", () => {
  beforeAll(() => ensureMessageGroups(["validation"]));

  describe("numeric and URL validators", () => {
    it("accepts public HTTPS URLs only", () => {
      expectAccepts(validateHttpsDomainUrl, "https://example.com/path");
      expectRejects(validateHttpsDomainUrl, "http://example.com");
      expectRejects(validateHttpsDomainUrl, "https://localhost/path");
    });

    it("accepts zero and positive prices only", () => {
      expectAccepts(validateNonNegativePrice, "0");
      expectAccepts(validateNonNegativePrice, "12.34");
      expectRejects(validateNonNegativePrice, "-1");
      expectRejects(validateNonNegativePrice, "not-money");
    });

    it("validates whole numbers with the field label", () => {
      const validate = validateWholeNumber("Capacity");
      expectAccepts(validate, "0");
      expectAccepts(validate, "2");
      expect(validate("1.5")).toBe("Capacity must be a whole number");
      expectRejects(validate, "9007199254740993");
    });
  });

  describe("validateEmail", () => {
    it("accepts a well-formed address", () => {
      expectAccepts(validateEmail, "person@example.com");
    });
    it("accepts uppercase address parts", () => {
      expectAccepts(validateEmail, "Person@Example.COM");
    });
    for (const bad of ["", "notanemail", "missing@domain", "@example.com"]) {
      it(`rejects ${JSON.stringify(bad)}`, () =>
        expectRejects(validateEmail, bad));
    }
    it("rejects an address past the contact length, naming the limit", () => {
      expect(validateEmail(`${"e".repeat(MAX_INPUT_LENGTH)}@example.com`)).toBe(
        "Email address must be 250 characters or fewer",
      );
    });
  });

  describe("validatePhone", () => {
    it("accepts a plus-prefixed number", () => {
      expectAccepts(validatePhone, "+441234567");
    });
    it("accepts a plain digit run with separators", () => {
      expectAccepts(validatePhone, "01234 567 890");
    });
    it("rejects fewer than six characters", () => {
      // The pattern requires a lead char plus 5+ more.
      expectRejects(validatePhone, "12345");
    });
    it("accepts exactly six characters", () => {
      expectAccepts(validatePhone, "123456");
    });
    for (const bad of ["", "abcdef", "phone!!"]) {
      it(`rejects ${JSON.stringify(bad)}`, () =>
        expectRejects(validatePhone, bad));
    }
    it("rejects a number past the phone length, naming the limit", () => {
      // Square packs the phone (with other small fields) into one 255-char
      // metadata entry, so the number must stay short; a length past the cap
      // is refused by count, not by format.
      expect(validatePhone("2".repeat(PHONE_FIELD_LENGTH + 1))).toBe(
        "Phone number must be 32 characters or fewer",
      );
    });
  });

  describe("validateUsername", () => {
    it("rejects an empty username", () => {
      expectRejects(validateUsername, "");
    });
    it("accepts a single character", () => {
      expectAccepts(validateUsername, "a");
    });
    it("accepts exactly two characters", () => {
      expectAccepts(validateUsername, "ab");
    });
    it("accepts exactly 250 characters", () => {
      expectAccepts(validateUsername, "a".repeat(250));
    });
    it("rejects 251 characters", () => {
      expect(validateUsername("a".repeat(251))).toBe(
        "Username must be 250 characters or fewer",
      );
    });
    it("accepts letters, digits, hyphens and underscores together", () => {
      expectAccepts(validateUsername, "Ab-9_z");
    });
    it("rejects other characters", () => {
      expectRejects(validateUsername, "ab!");
    });
    it("rejects a leading hyphen", () => {
      expectRejects(validateUsername, "-ab");
    });
    it("rejects a leading underscore", () => {
      expectRejects(validateUsername, "_ab");
    });
    it("accepts a hyphen or underscore that is not leading", () => {
      expectAccepts(validateUsername, "a-_b");
    });
  });

  it("defines the exact username field contract", () => {
    expect(getUsernameFieldBase()).toMatchObject({
      maxlength: 250,
      minlength: 1,
      name: "username",
      pattern: "[a-zA-Z0-9][a-zA-Z0-9_\\-]*",
      required: true,
      type: "text",
    });
  });

  describe("stored option validators", () => {
    it("accepts known contact fields and rejects unknown ones", () => {
      expectAccepts(validateListingFields, "email, phone, address");
      assertStringIncludes(
        validateListingFields("email, unknown") ?? "",
        "unknown",
      );
    });

    it("accepts exact update tiers only", () => {
      for (const tier of ["alpha", "beta", "release"]) {
        expectAccepts(validateUpdateTier, tier);
      }
      expectRejects(validateUpdateTier, "stable");
    });
  });

  describe("validateBookableDays", () => {
    it("rejects an empty selection", () => {
      expectRejects(validateBookableDays, "");
    });
    it("rejects a selection that is only separators", () => {
      // commaParts drops the empties, leaving nothing to book.
      expectRejects(validateBookableDays, " , , ");
    });
    it("rejects an unknown day name", () => {
      expectRejects(validateBookableDays, "Monday, Funday");
    });
    it("accepts valid, comma-separated day names", () => {
      expectAccepts(validateBookableDays, "Monday, Wednesday, Friday");
    });
    it("names the valid days, comma-and-space separated", () => {
      // The join separator of the valid-day list itself must survive the
      // copy: a message that runs the names together is not readable.
      assertStringIncludes(
        validateBookableDays("Funday") ?? "",
        "Use: Monday, Tuesday",
      );
    });
    it("VALID_DAY_NAMES lists all seven days, Monday first", () => {
      expect(VALID_DAY_NAMES).toHaveLength(7);
      expect(VALID_DAY_NAMES[0]).toBe("Monday");
      expect(VALID_DAY_NAMES[6]).toBe("Sunday");
    });
  });

  describe("validateDate", () => {
    it("accepts an ISO date", () => {
      expectAccepts(validateDate, "2026-07-07");
    });
    for (const bad of ["", "07/07/2026", "2026-13-01", "not-a-date"]) {
      it(`rejects ${JSON.stringify(bad)}`, () =>
        expectRejects(validateDate, bad));
    }
  });

  describe("description and datetime fields", () => {
    it("validates descriptions at the configured limit", () => {
      expectAccepts(validateDescription, "Short description");
      expectRejects(validateDescription, "x".repeat(MAX_TEXTAREA_LENGTH + 1));
    });

    it("keeps optional HTML hints in description fields", () => {
      expect(buildDescriptionField("Hint")).not.toHaveProperty("hintHtml");
      expect(buildDescriptionField("Hint", "<b>Hint</b>")).toMatchObject({
        hint: "Hint",
        hintHtml: "<b>Hint</b>",
        markdown: true,
        name: "description",
        type: "textarea",
      });
    });

    it("validates local datetimes", () => {
      expectAccepts(validateDatetime, "2026-07-20T12:30");
      expectRejects(validateDatetime, "not-a-datetime");
    });

    it("uses distinct listing and group visibility copy", () => {
      const listing = buildHiddenField("Listing");
      const group = buildHiddenField("Group");
      expect(listing.name).toBe("hidden");
      expect(listing.hint).not.toBe(group.hint);
      expect(listing.label).not.toBe(group.label);
      expect(listing.options).toEqual([
        { label: "Hide from public listings list", value: "1" },
      ]);
    });
    it("gives each visibility kind its own wording, not the other kind's", () => {
      // A swapped hint or label would still make the two kinds distinct,
      // so the exact copy of each is pinned here on its own.
      expect(buildHiddenField("Listing").label).toBe("Hidden listing");
      assertStringIncludes(
        buildHiddenField("Listing").hint ?? "",
        "The listing is still bookable",
      );
      expect(buildHiddenField("Group").label).toBe("Hidden Group");
      assertStringIncludes(
        buildHiddenField("Group").hint ?? "",
        "The group is still bookable",
      );
    });
  });

  it("defines exact slug field constraints", () => {
    expect(slugFieldBase()).toMatchObject({
      name: "slug",
      pattern: "[a-z0-9_\\-]+",
      required: true,
      type: "text",
    });
    expect(getSlugField()).toHaveProperty("hint");
    expect(slugFieldBase().validate("Valid Slug")).toBeNull();
    expectRejects(slugFieldBase().validate, "!!!");
  });

  describe("length-bounded text validators", () => {
    // A short value must pass; a `maxLength(N) -> maxLength(0)` mutant would
    // reject it, so this pins the bound is actually a positive length.
    it("validateAddress accepts a short address", () => {
      expectAccepts(validateAddress, "1 High Street");
    });
    it("validateAddress rejects an over-long address", () => {
      expectRejects(validateAddress, "x".repeat(5000));
    });
    it("validateSpecialInstructions accepts a short note", () => {
      expectAccepts(validateSpecialInstructions, "No nuts please");
    });
    it("validateSpecialInstructions rejects an over-long note", () => {
      expectRejects(validateSpecialInstructions, "x".repeat(1000));
    });
    it("validateName accepts a normal name", () => {
      expectAccepts(validateName, "Ada Lovelace");
    });
    it("validateName rejects an over-long buyer name, naming the limit", () => {
      expect(validateName("n".repeat(MAX_INPUT_LENGTH + 1))).toBe(
        "Name must be 250 characters or fewer",
      );
    });
  });
});
