import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  BLANK_CONTACT_INFO,
  CONTACT_INFO_FIELDS,
  CONTACT_INFO_KEYS,
  contactInfoFrom,
  pickContactInfo,
} from "#shared/contact-info.ts";

const ADA = {
  address: "1 High Street",
  email: "ada@example.com",
  name: "Ada",
  phone: "01234 567890",
  special_instructions: "No nuts",
};

describe("contact-info", () => {
  test("describes each field in reading order: the name, then each field a listing can ask for", () => {
    expect(
      CONTACT_INFO_KEYS.map((key) => ({ key, ...CONTACT_INFO_FIELDS[key] })),
    ).toEqual([
      { blob: "n", form: "name", key: "name", label: "Name", multiline: false },
      {
        blob: "e",
        form: "email",
        key: "email",
        label: "Email",
        multiline: false,
      },
      {
        blob: "p",
        form: "phone",
        key: "phone",
        label: "Phone",
        multiline: false,
      },
      {
        blob: "a",
        form: "address",
        key: "address",
        label: "Address",
        multiline: true,
      },
      {
        blob: "s",
        form: "specialInstructions",
        key: "special_instructions",
        label: "Special Instructions",
        multiline: true,
      },
    ]);
  });

  test("builds contact details by asking for each field key", () => {
    expect(contactInfoFrom((key) => `${key}!`)).toEqual({
      address: "address!",
      email: "email!",
      name: "name!",
      phone: "phone!",
      special_instructions: "special_instructions!",
    });
  });

  test("keeps only the contact details of a larger record", () => {
    const booking = { ...ADA, payment_id: "pi_1", ticket_token: "t" };
    expect(pickContactInfo(booking)).toEqual(ADA);
  });

  test("blank contact details hold an empty value for every field", () => {
    expect(BLANK_CONTACT_INFO).toEqual({
      address: "",
      email: "",
      name: "",
      phone: "",
      special_instructions: "",
    });
  });
});
