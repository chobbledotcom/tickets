import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  SETTINGS_ENDPOINT_DESTINATIONS,
  SETTINGS_ENDPOINT_NAMES,
  settingsEndpointPath,
  settingsEndpointReturnPath,
  settingsFormId,
  settingsFormTarget,
} from "#shared/settings/endpoints.ts";

describe("settings endpoints", () => {
  it("gives every endpoint its own path and its own form id", () => {
    const paths = SETTINGS_ENDPOINT_NAMES.map(settingsEndpointPath);
    const ids = SETTINGS_ENDPOINT_NAMES.map(settingsFormId);
    expect(new Set(paths).size).toBe(SETTINGS_ENDPOINT_NAMES.length);
    expect(new Set(ids).size).toBe(SETTINGS_ENDPOINT_NAMES.length);
  });

  it("puts each endpoint below /admin/settings/", () => {
    expect(settingsEndpointPath("tax")).toBe("/admin/settings/tax");
    expect(settingsEndpointPath("emailTest")).toBe(
      "/admin/settings/email/test",
    );
  });

  it("builds the form id from the slug, with a hyphen for each slash", () => {
    expect(settingsFormTarget("customDomainValidate")).toEqual({
      action: "/admin/settings/custom-domain/validate",
      id: "settings-custom-domain-validate",
    });
  });

  it("keeps the declared id where the slug cannot give it", () => {
    expect(settingsFormTarget("emailTemplatesAdmin")).toEqual({
      action: "/admin/settings/email-templates/admin",
      id: "settings-email-tpl-admin",
    });
    expect(settingsFormId("emailTemplatesConfirmation")).toBe(
      "settings-email-tpl-confirmation",
    );
  });

  it("names the return path for each endpoint", () => {
    expect(settingsEndpointReturnPath("superuser")).toBe(
      "/admin/settings/account",
    );
    expect(settingsEndpointReturnPath("resetDatabase")).toBe(
      "/admin/settings/advanced",
    );
    expect(settingsEndpointReturnPath("businessEmail")).toBe(
      "/admin/settings/emails",
    );
    expect(settingsEndpointReturnPath("customDomain")).toBe(
      "/admin/settings/domains",
    );
    expect(settingsEndpointReturnPath("emailTemplatesAdmin")).toBe(
      "/admin/settings/emails/admin",
    );
    expect(settingsEndpointReturnPath("emailTemplatesConfirmation")).toBe(
      "/admin/settings/emails/confirmation",
    );
    expect(settingsEndpointReturnPath("logisticsRunSheet")).toBe(
      "/admin/logistics/run-sheet",
    );
  });

  it("declares admin destinations for POST-only endpoints", () => {
    expect(Object.keys(SETTINGS_ENDPOINT_DESTINATIONS)).toHaveLength(37);
    expect(SETTINGS_ENDPOINT_DESTINATIONS.settingsHeaderImageDelete).toBe(
      "/admin/settings/header-image/delete",
    );
  });
});
