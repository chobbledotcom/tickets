import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { settingsEndpointPath } from "#shared/settings/endpoints.ts";
import { SETTINGS_FORMS } from "#shared/settings/forms.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminFormPost } from "#test-utils/session.ts";
import { enableFeature } from "#test-utils/settings.ts";

describeWithEnv("settings form routes", { db: true }, () => {
  it("every settings form posts to a route", async () => {
    await enableFeature("logistics");
    await enableFeature("warehouse");
    for (const form of Object.values(SETTINGS_FORMS)) {
      const response = (await adminFormPost(settingsEndpointPath(form.name)))
        .response;
      expect(response.status).not.toBe(404);
    }
  });
});
