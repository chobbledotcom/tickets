import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { settings } from "#db/settings.ts";
import { mapSequential } from "#fp";
import { effectiveMaxLength } from "#shared/forms/field.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import {
  SETTINGS_ENDPOINT_NAMES,
  settingsEndpointPath,
  settingsEndpointReturnPath,
} from "#shared/settings/endpoints.ts";
import { settingsFormFields } from "#shared/settings/forms.ts";
import {
  expectFlash,
  expectRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";

/** Every settings field that declares or inherits a length cap, derived from
 *  the endpoint and form registries so a new settings field is tested
 *  automatically. */
const CAPPED_SETTINGS_FIELDS = SETTINGS_ENDPOINT_NAMES.flatMap((endpoint) =>
  settingsFormFields(endpoint).flatMap((field) => {
    const limit = effectiveMaxLength(field);
    return limit === undefined
      ? []
      : [
          {
            endpoint,
            field: field.name,
            limit,
            path: settingsEndpointPath(endpoint),
            returnPath: settingsEndpointReturnPath(endpoint),
          },
        ];
  }),
);

/** Endpoints whose controls only render when host env vars or optional
 *  features are enabled; their POST caps are still checked below. */
const ENV_OR_FEATURE_GATED_ENDPOINTS = new Set([
  "customDomain",
  "hostSubdomain",
  "logisticsRunSheet",
  "square",
  "squareWebhook",
  "stripe",
  "sumup",
]);

describeWithEnv("settings length refusals", { db: true }, () => {
  it("renders every un-gated settings POST limit on its browser control", async () => {
    const visible = CAPPED_SETTINGS_FIELDS.filter(
      ({ endpoint }) => !ENV_OR_FEATURE_GATED_ENDPOINTS.has(endpoint),
    );
    const pages = [...new Set(visible.map(({ returnPath }) => returnPath))];
    const htmlByPage = new Map(
      await mapSequential(
        async (path: string): Promise<readonly [string, string]> => [
          path,
          await (await adminGet(path)).text(),
        ],
      )(pages),
    );
    for (const { field, limit, returnPath } of visible) {
      const html = htmlByPage.get(returnPath) ?? "";
      const control = html.match(
        new RegExp(`<(?:input|textarea)\\b[^>]*name="${field}"[^>]*>`),
      );
      assertStringIncludes(
        control?.[0] ?? "",
        `maxlength="${limit}"`,
        `${returnPath} ${field}`,
      );
    }
  });

  it("refuses every capped settings field past its browser limit before external calls", async () => {
    using fetch = stubFetch(new Error("Unexpected external call"));
    for (const { field, limit, path } of CAPPED_SETTINGS_FIELDS) {
      const { response } = await adminFormPost(path, {
        [field]: "x".repeat(limit + 1),
      });
      expectFlash(
        response,
        expect.stringContaining(`${limit} characters or fewer`),
        false,
      );
    }
    expect(fetch.calls).toHaveLength(0);
  });

  it("renders and enforces the listing defaults button text limit", async () => {
    const html = await (await adminGet("/admin/listing-defaults")).text();
    const control =
      html.match(/<input\b[^>]*name="bookNowText"[^>]*>/)?.[0] ?? "";
    assertStringIncludes(control, `maxlength="${MAX_INPUT_LENGTH}"`);

    const { response } = await adminFormPost("/admin/listing-defaults", {
      bookNowText: "x".repeat(MAX_INPUT_LENGTH + 1),
    });
    expectFlash(
      response,
      expect.stringContaining(`${MAX_INPUT_LENGTH} characters or fewer`),
      false,
    );
  });

  it("keeps a masked email key that exceeds the new limit", async () => {
    const oldKey = "x".repeat(MAX_INPUT_LENGTH + 1);
    await settings.update.email.apiKey(oldKey);
    const { response } = await adminFormPost("/admin/settings/email", {
      emailApiKey: MASK_SENTINEL,
      emailProvider: "resend",
    });
    expect(response.status).toBe(302);
    expect(settings.email.apiKey).toBe(oldKey);
  });

  it("accepts an email key exactly at the new limit", async () => {
    const key = "x".repeat(MAX_INPUT_LENGTH);
    await adminFormPost("/admin/settings/email", {
      emailApiKey: key,
      emailProvider: "resend",
    });
    expect(settings.email.apiKey).toBe(key);
  });

  it("refuses an oversized email key before any settings change", async () => {
    const { response } = await adminFormPost("/admin/settings/email", {
      emailApiKey: "x".repeat(MAX_INPUT_LENGTH + 1),
      emailProvider: "resend",
    });
    expectRedirectWithFlash(
      "/admin/settings/emails?form=settings-email#settings-email",
      expect.stringContaining(String(MAX_INPUT_LENGTH)),
      false,
    )(response);
    expect(settings.email.provider).toBe("");
  });
});
