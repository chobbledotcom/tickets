import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  SETTINGS_ENDPOINT_DESTINATIONS,
  SETTINGS_ENDPOINT_NAMES,
  SETTINGS_ENDPOINTS,
  settingsEndpointPath,
  settingsFormId,
  settingsFormTarget,
} from "#shared/settings/endpoints.ts";

describe("settings endpoints", () => {
  test("gives every endpoint its own path and its own form id", () => {
    const paths = SETTINGS_ENDPOINT_NAMES.map(settingsEndpointPath);
    const ids = SETTINGS_ENDPOINT_NAMES.map(settingsFormId);
    expect(new Set(paths).size).toBe(SETTINGS_ENDPOINT_NAMES.length);
    expect(new Set(ids).size).toBe(SETTINGS_ENDPOINT_NAMES.length);
  });

  test("puts each endpoint below /admin/settings/", () => {
    expect(settingsEndpointPath("tax")).toBe("/admin/settings/tax");
    expect(settingsEndpointPath("emailTest")).toBe(
      "/admin/settings/email/test",
    );
  });

  test("builds the form id from the slug, with a hyphen for each slash", () => {
    expect(settingsFormTarget("customDomainValidate")).toEqual({
      action: "/admin/settings/custom-domain/validate",
      id: "settings-custom-domain-validate",
    });
  });

  test("keeps the declared id where the slug cannot give it", () => {
    expect(settingsFormTarget("emailTemplatesAdmin")).toEqual({
      action: "/admin/settings/email-templates/admin",
      id: "settings-email-tpl-admin",
    });
    expect(settingsFormId("emailTemplatesConfirmation")).toBe(
      "settings-email-tpl-confirmation",
    );
  });

  test("names the page that each endpoint replies to", () => {
    expect(SETTINGS_ENDPOINTS.superuser.page).toBe("main");
    expect(SETTINGS_ENDPOINTS.resetDatabase.page).toBe("advanced");
  });

  test("names each admin destination after its endpoint", () => {
    expect(Object.keys(SETTINGS_ENDPOINT_DESTINATIONS)).toHaveLength(
      SETTINGS_ENDPOINT_NAMES.length,
    );
    expect(SETTINGS_ENDPOINT_DESTINATIONS.settingsHeaderImageDelete).toBe(
      "/admin/settings/header-image/delete",
    );
  });
});
