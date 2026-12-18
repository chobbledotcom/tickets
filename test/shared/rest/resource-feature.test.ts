import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  featureOffMessage,
  featureOffResponse,
} from "#shared/rest/resource-feature.ts";

describe("resource feature refusal", () => {
  it("names each feature in its disabled message", () => {
    expect([
      featureOffMessage("questions"),
      featureOffMessage("site"),
      featureOffMessage("externalSources"),
      featureOffMessage("attributes"),
    ]).toEqual([
      "The questions feature is disabled. Turn it on in Settings, then try again.",
      "The site feature is disabled. Turn it on in Settings, then try again.",
      "The external sources feature is disabled. Turn it on in Settings, then try again.",
      "The attributes feature is disabled. Turn it on in Settings, then try again.",
    ]);
  });

  it("answers 403 JSON with the disabled message", async () => {
    const response = featureOffResponse("attributes");
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error:
        "The attributes feature is disabled. Turn it on in Settings, then try again.",
    });
  });
});
