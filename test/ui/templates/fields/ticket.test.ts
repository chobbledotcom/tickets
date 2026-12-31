import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { FormParams } from "#shared/forms/data.ts";
import { renderFields } from "#shared/forms/rendering.tsx";
import {
  mergeListingFields,
  storedListingFields,
} from "#shared/listings/fields.ts";
import { getAddAttendeeFields } from "#templates/fields/add-attendee.ts";
import {
  extractContact,
  fieldsApi,
  formContactReader,
  getTicketFields,
  SUBDOMAIN_INPUT_PATTERN,
  tryValidateTicketContact,
} from "#templates/fields/ticket.ts";
import {
  validateAddress,
  validateEmail,
  validateName,
  validatePhone,
  validateSpecialInstructions,
} from "#templates/fields/validators.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { withSetting } from "#test-utils/settings.ts";
import { expectInvalid, expectValid } from "#test-utils/validation.ts";

// Helper: get the names of fields in order
const fieldNames = (setting: string, isPaid = false): string[] =>
  getTicketFields(storedListingFields(setting), isPaid).map((f) => f.name);

describe("getTicketFields — field composition", () => {
  it("includes the correct contact fields in order for each setting", () => {
    expect(fieldNames("email")).toEqual(["name", "email"]);
    expect(fieldNames("phone")).toEqual(["name", "phone"]);
    expect(fieldNames("address")).toEqual(["name", "address"]);
    expect(fieldNames("special_instructions")).toEqual([
      "name",
      "specialInstructions",
    ]);
    expect(fieldNames("email,phone")).toEqual(["name", "email", "phone"]);
    expect(fieldNames("email,phone,address,special_instructions")).toEqual([
      "name",
      "email",
      "phone",
      "address",
      "specialInstructions",
    ]);
  });

  it("ignores unknown field names", () => {
    expect(fieldNames("email,bogus,phone")).toEqual(["name", "email", "phone"]);
  });

  it("returns only name for empty setting", () => {
    expect(fieldNames("")).toEqual(["name"]);
  });

  it("pins the name and email field definitions", () => {
    expect(getTicketFields(storedListingFields("email"), false)).toEqual([
      {
        autocomplete: "name",
        label: "Your Name",
        maxlength: 250,
        name: "name",
        required: true,
        type: "text",
        validate: validateName,
      },
      {
        autocomplete: "email",
        label: "Your Email",
        maxlength: 250,
        name: "email",
        required: true,
        type: "email",
        validate: validateEmail,
      },
    ]);
  });

  it("pins the phone field's pattern and tooltip", () => {
    const phone = getTicketFields(storedListingFields("phone"), false)[1]!;
    expect(phone.pattern).toBe("[+\\d][\\d\\s\\-\\(\\)]{5,}");
    expect(phone.title).toBe(
      "Phone number (digits, spaces, hyphens, parentheses, optional leading +)",
    );
  });

  it("keeps the subdomain input pattern a DNS label", () => {
    expect(SUBDOMAIN_INPUT_PATTERN).toBe(
      "[a-z0-9]([a-z0-9\\-]{0,61}[a-z0-9])?",
    );
  });

  it("attaches the lookup panel to the address field only when a provider is set", async () => {
    await withSetting({ address_lookup_provider: "none" }, () => {
      expect(
        getTicketFields(storedListingFields("address"), false)[1]!.beforeHtml,
      ).toBe(undefined);
    });
    await withSetting({ address_lookup_provider: "easypostcodes" }, () => {
      const withPanel = getTicketFields(
        storedListingFields("address"),
        false,
      )[1]!;
      expect(typeof withPanel.beforeHtml).toBe("string");
      assertStringIncludes(withPanel.beforeHtml ?? "", "<fieldset");
      // The panel never attaches to a non-address field.
      expect(
        getTicketFields(storedListingFields("email"), false)[1]!.beforeHtml,
      ).toBe(undefined);
    });
  });
});

describe("extractContact", () => {
  it("reads every contact field from validated values", () => {
    expect(
      extractContact({
        address: "1 Road",
        email: "ada@example.com",
        name: "Ada Byron",
        phone: "07946 123456",
        specialInstructions: "Leave at the desk",
      }),
    ).toEqual({
      address: "1 Road",
      email: "ada@example.com",
      name: "Ada Byron",
      phone: "07946 123456",
      special_instructions: "Leave at the desk",
    });
  });

  it("answers with empty strings for absent optional fields", () => {
    expect(
      extractContact({
        address: null,
        email: null,
        name: "Ada Byron",
        phone: null,
        specialInstructions: null,
      }),
    ).toEqual({
      address: "",
      email: "",
      name: "Ada Byron",
      phone: "",
      special_instructions: "",
    });
  });
});

describe("tryValidateTicketContact", () => {
  const onError = (message: string) => new Response(message, { status: 400 });

  it("validates and trims required contact fields from a form reader", () => {
    const form = new FormParams({
      email: " ada@example.com ",
      name: " Ada Byron ",
      specialInstructions: " Ring bell ",
    });
    const result = tryValidateTicketContact(
      formContactReader(form),
      storedListingFields("email,special_instructions"),
      onError,
      false,
    );
    expect(result).toEqual({
      address: "",
      email: "ada@example.com",
      name: "Ada Byron",
      phone: "",
      special_instructions: "Ring bell",
    });
  });

  it("reports missing required fields and format errors through onError", async () => {
    const missing = tryValidateTicketContact(
      () => "   ",
      storedListingFields("email"),
      onError,
      false,
    );
    expect(missing).toBeInstanceOf(Response);
    expect(await (missing as Response).text()).toBe("Your Name is required");

    const badEmail = tryValidateTicketContact(
      (key) => (key === "name" ? "Ada" : "not-an-email"),
      storedListingFields("email"),
      onError,
      false,
    );
    expect(badEmail).toBeInstanceOf(Response);
    expect(await (badEmail as Response).text()).toBe(
      "Please enter a valid email address",
    );
  });

  it("enforces email when paid with Square", async () => {
    using _s = stub(fieldsApi, "getSettingCached", () => "square");
    const result = tryValidateTicketContact(
      (key) => (key === "name" ? "Ada" : ""),
      storedListingFields(""),
      onError,
      true,
    );
    expect(result).toBeInstanceOf(Response);
    expect(await (result as Response).text()).toBe("Your Email is required");
  });
});

describe("getTicketFields — field validation", () => {
  it("email field validates format and is required", () => {
    expectInvalid("Please enter a valid email address")(
      getTicketFields(storedListingFields("email"), false),
      { email: "not-an-email", name: "Jane" },
    );
    expectValid(getTicketFields(storedListingFields("email"), false), {
      email: "jane@example.com",
      name: "Jane",
    });
  });

  it("phone field validates format and is required", () => {
    expectInvalid("Please enter a valid phone number")(
      getTicketFields(storedListingFields("phone"), false),
      { name: "Jane", phone: "abc" },
    );
    expectInvalid("Your Phone Number is required")(
      getTicketFields(storedListingFields("phone"), false),
      { name: "Jane", phone: "" },
    );
    expectValid(getTicketFields(storedListingFields("phone"), false), {
      name: "Jane",
      phone: "+1 555 123 4567",
    });
  });

  it("address field is required and validates length", () => {
    expectInvalid("Your Address is required")(
      getTicketFields(storedListingFields("address"), false),
      { address: "", name: "Jane" },
    );
    expectValid(getTicketFields(storedListingFields("address"), false), {
      address: "123 Main St",
      name: "Jane",
    });
  });

  it("special_instructions field is required", () => {
    expectInvalid("Special Instructions is required")(
      getTicketFields(storedListingFields("special_instructions"), false),
      { name: "Jane", specialInstructions: "" },
    );
  });

  it("renders with correct autocomplete attributes for HTML", () => {
    const html = renderFields(
      getTicketFields(storedListingFields("email,phone,address"), false),
    );
    expectIncludesAll(html, [
      'autocomplete="name"',
      'autocomplete="email"',
      'autocomplete="tel"',
      'autocomplete="street-address"',
    ]);
  });
});

describe("getAddAttendeeFields — autocomplete", () => {
  it("disables native autofill on the admin contact fields", () => {
    // Admin enters another person's PII here; the browser must not store or
    // suggest it, so every contact field is forced to autocomplete="off"
    // (unlike the public ticket form, which keeps semantic autocomplete).
    const fields = getAddAttendeeFields(
      storedListingFields("email,phone,address"),
      false,
    );
    const contactFields = fields.filter((f) =>
      ["name", "email", "phone", "address"].includes(f.name),
    );
    expect(contactFields).toHaveLength(4);
    for (const field of contactFields) {
      expect(field.autocomplete).toBe("off");
    }
    const html = renderFields(fields);
    assert(!html.includes('autocomplete="email"'));
    assert(!html.includes('autocomplete="tel"'));
    assert(!html.includes('autocomplete="street-address"'));
  });
});

describe("getTicketFields — Square payment provider", () => {
  it("injects email for paid listings when Square is active", () => {
    using _s = stub(fieldsApi, "getSettingCached", () => "square");
    expect(fieldNames("phone", true)).toEqual(["name", "email", "phone"]);
  });

  it("does not inject email for free listings", () => {
    using _s = stub(fieldsApi, "getSettingCached", () => "square");
    expect(fieldNames("phone", false)).toEqual(["name", "phone"]);
  });

  it("does not duplicate email when already present", () => {
    using _s = stub(fieldsApi, "getSettingCached", () => "square");
    expect(fieldNames("email,phone", true)).toEqual(["name", "email", "phone"]);
  });

  it("injects email even for empty fields setting when paid", () => {
    using _s = stub(fieldsApi, "getSettingCached", () => "square");
    expect(fieldNames("", true)).toEqual(["name", "email"]);
  });
});

describe("mergeListingFields", () => {
  it("returns empty string for empty input", () => {
    expect(mergeListingFields([])).toBe("");
    expect(
      mergeListingFields([storedListingFields(""), storedListingFields("")]),
    ).toBe("");
  });

  it("returns the single setting unchanged", () => {
    expect(mergeListingFields([storedListingFields("phone")])).toBe("phone");
    expect(mergeListingFields([storedListingFields("email,phone")])).toBe(
      "email,phone",
    );
  });

  it("returns the union of all fields across listings", () => {
    expect(
      mergeListingFields([
        storedListingFields("email"),
        storedListingFields("phone"),
      ]),
    ).toBe("email,phone");
    expect(
      mergeListingFields([
        storedListingFields("email"),
        storedListingFields("phone,address"),
      ]),
    ).toBe("email,phone,address");
    expect(
      mergeListingFields([
        storedListingFields("email,special_instructions"),
        storedListingFields("phone"),
      ]),
    ).toBe("email,phone,special_instructions");
  });

  it("sorts output in canonical CONTACT_FIELDS order", () => {
    expect(
      mergeListingFields([
        storedListingFields("address"),
        storedListingFields("email"),
      ]),
    ).toBe("email,address");
  });
});

describe("validatePhone", () => {
  it("accepts international and local formats", () => {
    expect(validatePhone("+1 234 567 8900")).toBeNull();
    expect(validatePhone("+1 (555) 123-4567")).toBeNull();
    expect(validatePhone("+44-20-1234-5678")).toBeNull();
    expect(validatePhone("1234567890")).toBeNull();
  });

  it("rejects short, lettered, or empty values", () => {
    expect(validatePhone("123")).not.toBeNull();
    expect(validatePhone("abc1234567")).not.toBeNull();
    expect(validatePhone("")).not.toBeNull();
  });

  it("rejects a phone number too long for checkout metadata", () => {
    expect(validatePhone("2".repeat(33))).toBe(
      "Phone number must be 32 characters or fewer",
    );
    expect(validatePhone("2".repeat(32))).toBeNull();
  });
});

describe("validateName", () => {
  it("accepts a name within 250 characters", () => {
    expect(validateName("Ada Lovelace")).toBeNull();
    expect(validateName("n".repeat(250))).toBeNull();
  });

  it("rejects a name too long for checkout metadata", () => {
    expect(validateName("n".repeat(251))).toBe(
      "Name must be 250 characters or fewer",
    );
  });
});

describe("validateAddress", () => {
  it("accepts addresses within 250 characters", () => {
    expect(validateAddress("123 Main St")).toBeNull();
    expect(validateAddress("a".repeat(250))).toBeNull();
    expect(
      validateAddress("123 Main St\nApt 4\nSpringfield, IL 62701"),
    ).toBeNull();
  });

  it("rejects addresses over 250 characters", () => {
    expect(validateAddress("a".repeat(251))).toBe(
      "Address must be 250 characters or fewer",
    );
  });
});

describe("validateSpecialInstructions", () => {
  it("accepts instructions within 250 characters", () => {
    expect(validateSpecialInstructions("No nuts please")).toBeNull();
    expect(validateSpecialInstructions("a".repeat(250))).toBeNull();
  });

  it("rejects instructions over 250 characters", () => {
    expect(validateSpecialInstructions("a".repeat(251))).toBe(
      "Special instructions must be 250 characters or fewer",
    );
  });
});
