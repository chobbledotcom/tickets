import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { fn } from "@std/expect/fn";
import { beforeEach, describe, it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import {
  createSettingsHandler,
  type ErrorPageFn,
} from "#routes/admin/settings/helpers.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import { expectSeeOther } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  lastLogMessage,
  makeMockErrorPage,
  runHandler,
} from "#test-utils/settings-handlers.ts";

/** A createSettingsHandler reading "value" with a spy save, plus that spy. */
const makeCreate = (
  overrides: Partial<Parameters<typeof createSettingsHandler>[0]> = {},
) => {
  const saveFn = fn(() => Promise.resolve());
  const handler = createSettingsHandler({
    endpoint: "superuser",
    extract: (form) => form.getString("value"),
    label: "Test",
    save: saveFn,
    ...overrides,
  } as Parameters<typeof createSettingsHandler>[0]);
  return { handler, saveFn };
};

describeWithEnv("createSettingsHandler", { db: true }, () => {
  let mockErrorPage: ErrorPageFn & ReturnType<typeof fn>;

  beforeEach(() => {
    mockErrorPage = makeMockErrorPage();
  });

  it("redirects with flash on success", async () => {
    const { handler, saveFn } = makeCreate({ label: "Test setting" });
    const res = await runHandler(handler, { value: "hello" }, mockErrorPage);

    expectSeeOther(res, "/admin/settings", "form=settings-superuser");
    expectFlash(res, "Test setting updated");
    expect(saveFn).toHaveBeenCalledWith("hello");
    expect(await lastLogMessage()).toBe("Test setting updated");
  });

  it("uses custom log fn for activity log and flash message", async () => {
    const { handler } = makeCreate({ log: (v) => `Set to ${v}` });
    const res = await runHandler(handler, { value: "y" }, mockErrorPage);

    expect(await lastLogMessage()).toBe("Set to y");
    expectFlash(res, "Set to y");
  });

  const VALIDATION_CASES: {
    name: string;
    validate: (v: unknown) => string | null | Promise<string | null>;
    message: string;
  }[] = [
    {
      message: "Value is required",
      name: "calls errorPage and skips save when validation fails",
      validate: (v) => (v === "" ? "Value is required" : null),
    },
    {
      message: "Async error",
      name: "async validator is awaited before save",
      validate: (v) => Promise.resolve(v === "" ? "Async error" : null),
    },
  ];

  for (const { name, validate, message } of VALIDATION_CASES) {
    it(name, async () => {
      const { handler, saveFn } = makeCreate({ validate });
      const res = await runHandler(handler, { value: "" }, mockErrorPage);

      expect(res.status).toBe(422);
      expect(saveFn).not.toHaveBeenCalled();
      expect(mockErrorPage).toHaveBeenCalledWith(message, "settings-superuser");
    });
  }

  describe("taskName", () => {
    it("saves under the task when the sent settings version matches", async () => {
      await settings.loadKeys([]);
      const { handler, saveFn } = makeCreate({ taskName: "settings-test" });
      const res = await runHandler(
        handler,
        { settingsVersion: String(settings.version), value: "hello" },
        mockErrorPage,
      );

      expect(res.status).toBe(303);
      expect(saveFn).toHaveBeenCalledWith("hello");
      expect(mockErrorPage).not.toHaveBeenCalled();
    });

    it("refuses the save when the sent settings version is stale", async () => {
      await settings.loadKeys([]);
      const { handler, saveFn } = makeCreate({ taskName: "settings-test" });
      await runHandler(
        handler,
        { settingsVersion: String(settings.version + 1), value: "hello" },
        mockErrorPage,
      );

      expect(saveFn).not.toHaveBeenCalled();
      expect(mockErrorPage).toHaveBeenCalledWith(
        t("error.settings_changed"),
        "settings-superuser",
        409,
      );
    });
  });

  it("proceeds without calling errorPage when no validate function provided", async () => {
    const { handler, saveFn } = makeCreate();
    const res = await runHandler(handler, { value: "" }, mockErrorPage);

    expect(res.status).toBe(303);
    expect(saveFn).toHaveBeenCalledWith("");
    expect(mockErrorPage).not.toHaveBeenCalled();
  });

  describe("redirect targets", () => {
    it("redirects to the advanced page for an advanced endpoint", async () => {
      const { handler } = makeCreate({ endpoint: "resetDatabase" });
      const res = await runHandler(handler, { value: "x" }, mockErrorPage);
      expectSeeOther(res, "/admin/settings/advanced");
    });

    it("redirects to the main settings page without an endpoint or a path", async () => {
      const { handler } = makeCreate({ endpoint: undefined });
      const res = await runHandler(handler, { value: "x" }, mockErrorPage);
      expectSeeOther(res, /^\/admin\/settings\?/);
    });

    it("redirects to custom path when redirectTo is set", async () => {
      const { handler } = makeCreate({
        redirectTo: "/admin/site",
      });
      const res = await runHandler(handler, { value: "x" }, mockErrorPage);
      expectSeeOther(res, "/admin/site");
    });

    it("omits form= param from redirect when no endpoint is given", async () => {
      const { handler } = makeCreate({
        endpoint: undefined,
        redirectTo: "/admin/site",
      });
      const res = await runHandler(handler, { value: "x" }, mockErrorPage);
      const location = res.headers.get("location") ?? "";
      assert(!location.includes("form="));
    });

    it("passes no formId to errorPage when no endpoint is given", async () => {
      const { handler } = makeCreate({
        endpoint: undefined,
        redirectTo: "/admin/site",
        validate: () => "error",
      });
      await runHandler(handler, { value: "x" }, mockErrorPage);
      expect(mockErrorPage).toHaveBeenCalledWith("error", undefined);
    });
  });
});
