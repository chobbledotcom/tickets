/** Direct tests for settings/fields.ts — the custom settings form fields the
 *  admin routes render and post. */

import { assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { MAX_EMAIL_TEMPLATE_LENGTH } from "#db/settings/constants.ts";
import type { Field } from "#shared/forms/field.ts";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { PAYMENT_PROVIDERS } from "#shared/payment-providers.ts";
import {
  CUSTOM_SETTINGS_FIELDS,
  emailTemplateSettingsFields,
  settingsFieldAttributes,
} from "#shared/settings/fields.ts";
import { byName } from "#test-utils/fields.ts";
import { allEnglishMessages } from "#test-utils/i18n.ts";

const en = await allEnglishMessages(["settings", "sms"]);

/** The custom endpoints whose routes check their fields. */
const ROUTE_ENDPOINTS = [
  "appleWallet",
  "customDomain",
  "email",
  "emailTemplatesAdmin",
  "emailTemplatesConfirmation",
  "googleWallet",
  "hostSubdomain",
  "logisticsRunSheet",
  "smsGateway",
  "square",
  "squareWebhook",
  "stripe",
  "sumup",
] as const;

type RouteEndpoint = (typeof ROUTE_ENDPOINTS)[number];

const routeEndpoints = (): RouteEndpoint[] =>
  Object.keys(CUSTOM_SETTINGS_FIELDS) as RouteEndpoint[];

/** The fields one custom form declares, or a loud miss. */
const fieldsOf = (endpoint: RouteEndpoint): readonly Field[] => {
  const fields = CUSTOM_SETTINGS_FIELDS[endpoint];
  if (!fields) throw new Error(`No custom settings fields for ${endpoint}`);
  return fields();
};

describe("CUSTOM_SETTINGS_FIELDS", () => {
  test("covers exactly the custom endpoints the settings routes use", () => {
    expect(Object.keys(CUSTOM_SETTINGS_FIELDS).sort()).toEqual(
      [...ROUTE_ENDPOINTS].sort(),
    );
  });

  test("declares every field name exactly once within its form", () => {
    for (const formId of routeEndpoints()) {
      const names = fieldsOf(formId).map((field) => field.name);
      expect(new Set(names).size, formId).toBe(names.length);
      expect(names.length, formId).toBeGreaterThan(0);
    }
  });

  test("labels each field from the catalog key that names it", () => {
    expect(byName(fieldsOf("customDomain"), "customDomain").label).toBe(
      en["settings.advanced.domain_label"],
    );
    expect(byName(fieldsOf("hostSubdomain"), "subdomain").label).toBe(
      en["settings.subdomain.subdomain_label"],
    );
    expect(byName(fieldsOf("smsGateway"), "smsGatewayUsername").label).toBe(
      en["sms.settings.username"],
    );
  });

  test("caps every secret at the limit its input kind accepts", () => {
    // The email templates carry their own cap. The tests below pin it.
    const capped = routeEndpoints().filter(
      (name) => !name.startsWith("emailTemplates"),
    );
    for (const formId of capped) {
      for (const field of fieldsOf(formId)) {
        if (field.type === "password") {
          expect(field.maxlength, `${formId} ${field.name}`).toBe(
            MAX_INPUT_LENGTH,
          );
        } else if (field.type === "textarea") {
          expect(field.maxlength, `${formId} ${field.name}`).toBe(
            MAX_TEXTAREA_LENGTH,
          );
        }
      }
    }
  });

  test("names each provider's secret field where its save route reads it", () => {
    const secretFields = {
      square: PAYMENT_PROVIDERS.square.secretField,
      stripe: PAYMENT_PROVIDERS.stripe.secretField,
      sumup: PAYMENT_PROVIDERS.sumup.secretField,
    } as const;
    for (const [formId, secretField] of Object.entries(secretFields) as [
      RouteEndpoint,
      string,
    ][]) {
      const names = fieldsOf(formId).map((field) => field.name);
      assertArrayIncludes(names, [secretField], formId);
    }
  });
});

describe("emailTemplateSettingsFields", () => {
  test("declares the subject line and both bodies", () => {
    const fields = emailTemplateSettingsFields();
    expect(fields.map((field) => field.name)).toEqual([
      "subject",
      "html",
      "text",
    ]);
    expect(fields.map((field) => field.type)).toEqual([
      "text",
      "textarea",
      "textarea",
    ]);
  });

  test("caps the subject like an input and the bodies like templates", () => {
    const fields = emailTemplateSettingsFields();
    expect(settingsFieldAttributes(fields, "subject")).toEqual({
      maxlength: MAX_INPUT_LENGTH,
      name: "subject",
    });
    for (const body of ["html", "text"] as const) {
      expect(settingsFieldAttributes(fields, body)).toEqual({
        maxlength: MAX_EMAIL_TEMPLATE_LENGTH,
        name: body,
      });
    }
  });
});

describe("settingsFieldAttributes", () => {
  test("answers a named field's browser limit", () => {
    const appleWallet = fieldsOf("appleWallet");
    expect(settingsFieldAttributes(appleWallet, "appleWalletTeamId")).toEqual({
      maxlength: MAX_INPUT_LENGTH,
      name: "appleWalletTeamId",
    });
    expect(
      settingsFieldAttributes(appleWallet, "appleWalletSigningCert"),
    ).toEqual({
      maxlength: MAX_TEXTAREA_LENGTH,
      name: "appleWalletSigningCert",
    });
  });

  test("throws for a name no declared field carries", () => {
    expect(() => settingsFieldAttributes(fieldsOf("email"), "nope")).toThrow(
      "Settings field does not exist: nope",
    );
  });
});
