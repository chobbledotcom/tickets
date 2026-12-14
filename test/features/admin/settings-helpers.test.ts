/**
 * The settings form plumbing the settings routes share: the central
 * single-line limit, applied before any save, and masked-secret handling.
 */

import { expect } from "@std/expect";
import { beforeEach, it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import {
  createSettingsHandler,
  type ErrorPageFn,
  type SettingsFormHandler,
  type SettingsHandlerConfig,
  secretFieldHandler,
  settingsFormRouteHandler,
  settingsHandler,
} from "#routes/admin/settings/helpers.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import { expectRedirect, redirectFormId } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { type MockOf, mockFn } from "#test-utils/mock-fn.ts";
import { mockFormRequest } from "#test-utils/request.ts";
import { testCookie, testCsrfToken } from "#test-utils/session.ts";
import {
  makeMockErrorPage,
  runHandler,
} from "#test-utils/settings-handlers.ts";

const FIELD = "emailApiKey";
const FORM_ID = "settings-email";
const LENGTH_ERROR = `API Key must be ${MAX_INPUT_LENGTH} characters or fewer`;

/** A `save` spy a handler config can take, with its calls still readable. */
type SaveSpy = MockOf<(value: string) => Promise<void>>;

const makeSave = (): SaveSpy => mockFn(() => Promise.resolve());

/** One handler config: the email API key field, saved by the given spy. */
const emailKeyConfig = (saveFn: SaveSpy): SettingsHandlerConfig<string> => ({
  endpoint: "email",
  extract: (form) => form.getString(FIELD),
  label: "Email settings",
  save: saveFn,
});

/** The handlers that save the email API key, one wrapper per tier. */
const KEY_SAVERS: [
  name: string,
  make: (saveFn: SaveSpy) => SettingsFormHandler,
][] = [
  [
    "createSettingsHandler",
    (saveFn) => createSettingsHandler(emailKeyConfig(saveFn)),
  ],
  [
    "secretFieldHandler",
    (saveFn) =>
      secretFieldHandler({
        endpoint: "email",
        field: FIELD,
        label: "API key",
        save: saveFn,
      }),
  ],
];

describeWithEnv("settings form helpers", { db: true }, () => {
  let errorPage: MockOf<ErrorPageFn>;

  beforeEach(() => {
    errorPage = makeMockErrorPage();
  });

  for (const [name, makeHandler] of KEY_SAVERS) {
    it(`${name} refuses a value of ${MAX_INPUT_LENGTH + 1} characters before the save`, async () => {
      const saveFn = makeSave();
      const response = await runHandler(
        makeHandler(saveFn),
        { [FIELD]: "x".repeat(MAX_INPUT_LENGTH + 1) },
        errorPage,
      );

      expect(response.status).toBe(400);
      expect(errorPage).toHaveBeenCalledWith(LENGTH_ERROR, FORM_ID);
      expect(saveFn).not.toHaveBeenCalled();
    });
  }

  it(`createSettingsHandler saves a value of exactly ${MAX_INPUT_LENGTH} characters`, async () => {
    const value = "k".repeat(MAX_INPUT_LENGTH);
    const saveFn = makeSave();
    const response = await runHandler(
      createSettingsHandler(emailKeyConfig(saveFn)),
      { [FIELD]: value },
      errorPage,
    );

    expect(saveFn).toHaveBeenCalledWith(value);
    expectRedirect(response, "/admin/settings", `form=${FORM_ID}`);
    expectFlash(response, "Email settings updated");
  });

  it("createSettingsHandler skips the limit for a masked no-change sentinel", async () => {
    const saveFn = makeSave();
    const response = await runHandler(
      createSettingsHandler(emailKeyConfig(saveFn)),
      { [FIELD]: MASK_SENTINEL },
      errorPage,
    );

    expect(saveFn).toHaveBeenCalledWith(MASK_SENTINEL);
    expect(errorPage).not.toHaveBeenCalled();
    expectFlash(response, "Email settings updated");
  });

  it("secretFieldHandler redirects a masked sentinel as unchanged without saving", async () => {
    const saveFn = makeSave();
    const response = await runHandler(
      secretFieldHandler({
        endpoint: "email",
        field: FIELD,
        label: "API key",
        save: saveFn as (value: string) => Promise<void>,
      }),
      { [FIELD]: MASK_SENTINEL },
      errorPage,
    );

    expect(saveFn).not.toHaveBeenCalled();
    expectRedirect(response, "/admin/settings", `form=${FORM_ID}`);
    expectFlash(response, "API key unchanged");
  });

  it("settingsHandler runs the single-line limit inside the ready-made route", async () => {
    const saveFn = makeSave();
    const route = settingsHandler(emailKeyConfig(saveFn));
    const response = await route(
      mockFormRequest(
        "/admin/settings",
        {
          [FIELD]: "x".repeat(MAX_INPUT_LENGTH + 1),
          csrfToken: await testCsrfToken(),
        },
        await testCookie(),
      ),
    );

    expect(response.status).toBe(302);
    expect(redirectFormId(response)).toBe(FORM_ID);
    expectFlash(response, LENGTH_ERROR, false);
    expect(saveFn).not.toHaveBeenCalled();
  });

  it("settingsFormRouteHandler flashes parse errors and saves valid parsed values", async () => {
    const saveFn = makeSave();
    const route = settingsFormRouteHandler<string>({
      endpoint: "email",
      label: "Email settings",
      parse: (form) => {
        const value = form.getString(FIELD);
        return value
          ? { valid: true, values: value }
          : { error: "Missing key", valid: false };
      },
      save: saveFn,
    });

    const bad = await route(
      mockFormRequest(
        "/admin/settings",
        { [FIELD]: "", csrfToken: await testCsrfToken() },
        await testCookie(),
      ),
    );
    expect(bad.status).toBe(302);
    expect(redirectFormId(bad)).toBe(FORM_ID);
    expectFlash(bad, "Missing key", false);
    expect(saveFn).not.toHaveBeenCalled();

    const good = await route(
      mockFormRequest(
        "/admin/settings",
        { [FIELD]: "ok-key", csrfToken: await testCsrfToken() },
        await testCookie(),
      ),
    );
    expect(good.status).toBe(302);
    expect(redirectFormId(good)).toBe(FORM_ID);
    expectFlash(good, "Email settings updated");
    expect(saveFn).toHaveBeenCalledWith("ok-key");
  });
});
