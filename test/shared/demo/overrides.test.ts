/**
 * Demo-mode form overrides: which fields a demo install fills with sample
 * values, and the wrappers that run them. This mirror is what the mutation
 * gate runs against overrides.ts.
 */

import { assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, it } from "@std/testing/bdd";
import { setDemoModeForTest } from "#shared/demo/mode.ts";
import {
  applyDemoOverrides,
  demoOverrideValue,
  LOGISTICS_DEMO_FIELDS,
  loadAfterDemoOverrides,
} from "#shared/demo/overrides.ts";
import { FormParams } from "#shared/forms/data.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("demo overrides", { db: true }, () => {
  afterEach(() => {
    setDemoModeForTest(false);
  });

  const formWith = (fields: Record<string, string>): FormParams =>
    new FormParams(fields);

  it("leaves the form alone while demo mode is off", () => {
    const form = formWith({ name: "Real Person" });

    const result = applyDemoOverrides(form, {
      name: ["Demo Person"],
    });

    expect(result).toBe(form);
    expect(result.get("name")).toBe("Real Person");
  });

  it("replaces a filled field with one of the sample values", () => {
    setDemoModeForTest(true);
    const form = formWith({ name: "Real Person", untouched: "kept" });

    const result = applyDemoOverrides(form, {
      name: ["Demo Person", "Another Person"],
    });

    expect(result).toBe(form);
    assertArrayIncludes(
      ["Demo Person", "Another Person"],
      [result.get("name")],
    );
    expect(result.get("untouched")).toBe("kept");
  });

  it("keeps an empty field empty, and never adds an absent one", () => {
    setDemoModeForTest(true);
    const form = formWith({ name: "" });

    const result = applyDemoOverrides(form, {
      absent: ["Never Set"],
      name: ["Demo Person"],
    });

    expect(result.get("name")).toBe("");
    expect(result.has("absent")).toBe(false);
  });

  it("applies the overrides before the loader runs", async () => {
    setDemoModeForTest(true);
    const form = formWith({ name: "Real Person" });

    const seen: string[] = [];
    const loaded = await loadAfterDemoOverrides(
      form,
      { name: ["Demo"] },
      () => {
        seen.push(form.get("name") ?? "");
        return Promise.resolve(3);
      },
    );

    expect(loaded).toBe(3);
    expect(seen).toEqual(["Demo"]);
  });

  it("the Logistics tab clears the pinned latitude and longitude", () => {
    setDemoModeForTest(true);
    const form = formWith({ lat: "51.5072", lng: "-0.1276" });

    applyDemoOverrides(form, LOGISTICS_DEMO_FIELDS);

    expect([form.get("lat"), form.get("lng")]).toEqual(["", ""]);
  });

  it("hands the loader's empty answer through", async () => {
    setDemoModeForTest(true);

    const loaded = await loadAfterDemoOverrides(formWith({}), {}, () =>
      Promise.resolve(null),
    );

    expect(loaded).toBeNull();
  });

  it("demoOverrideValue replaces only non-empty strings while demo mode is active", () => {
    expect(demoOverrideValue("Real Job", ["Demo Job"])).toBe("Real Job");
    setDemoModeForTest(true);
    expect(demoOverrideValue("", ["Demo Job"])).toBe("");
    expect(demoOverrideValue("Real Job", ["Demo Job"])).toBe("Demo Job");
  });
});
