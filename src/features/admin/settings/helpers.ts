/**
 * Admin form helpers — composable utilities to reduce boilerplate
 * in admin route handlers that follow the extract → validate → save →
 * logActivity → redirect pattern.
 *
 * The convenience functions (settingsHandler, settingsToggle, etc.)
 * return complete route handlers with auth wrapping baked in.
 * The lower-level composable functions (createSettingsHandler, etc.)
 * return SettingsFormHandler for use with settingsPageRoute.
 */

import { logActivity } from "#db/activity-log.ts";
import { getCacheState } from "#db/settings/cache-state.ts";
import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import {
  type AuthPolicy,
  type AuthSession,
  gatedPost,
  OWNER_FORM,
  withAuth,
} from "#routes/auth.ts";
import { errorRedirect, jsonResponse, redirect } from "#routes/response.ts";
import { adminPattern } from "#shared/admin-surface.ts";
import { staleEditMessage } from "#shared/flash-context.ts";
import type { FormParams } from "#shared/form-data.ts";
import { formFieldError } from "#shared/forms/constraints.ts";
import { stripSensitiveSavedFields } from "#shared/forms/saved-data.ts";
import {
  processSecretField,
  type SecretFieldResult,
} from "#shared/forms/secret.ts";
import type { ValidationResult } from "#shared/forms/validation.ts";
import { mapValidationError } from "#shared/optional-validate.ts";
import { normalizePath } from "#shared/path.ts";
import { getRequestTrace } from "#shared/request-context.ts";
import { ok } from "#shared/response.ts";
import type { RequestRoute, ResponseHandler } from "#shared/response-steps.ts";
import {
  type SettingsEndpointName,
  settingsEndpointReturnPath,
  settingsFormId,
} from "#shared/settings/endpoints.ts";
import { settingsFormFields } from "#shared/settings/forms.ts";
import {
  type SettingsPageKey,
  settingsPagePath,
} from "#shared/settings/pages.ts";
import {
  groupForAction,
  reviewedSettings,
  reviewMatches,
} from "#shared/settings/review.ts";

// ── Types ───────────────────────────────────────────────────────────

type ErrorPageFn = ResponseHandler<
  [error: string, formId?: string, status?: number]
>;

type SettingsFormHandler = ResponseHandler<
  [form: FormParams, errorPage: ErrorPageFn, session: AuthSession]
>;

type ValidateFn<T> = (value: T) => string | null | Promise<string | null>;

type SaveRefusal = { error: string; status: number };

type SaveResult<Success = void> =
  | Success
  | Promise<Success | SaveRefusal | null>;

type SaveFn<T> = (value: T, form: FormParams) => SaveResult;

/** Redirect target: the page and form of a settings endpoint, a custom path
 * for a page outside settings, or else the main settings page. `auth`
 * overrides the form policy (default owner-only), so non-settings pages such
 * as the shared public-site editor can widen who can save. */
type RedirectOpts = {
  endpoint?: SettingsEndpointName | undefined;
  redirectTo?: string;
  auth?: AuthPolicy<"form">;
};

// ── Route wrappers ──────────────────────────────────────────────────

const SETTINGS_PATH = adminPattern("settings");

const pathFor = (opts: RedirectOpts): string => {
  if (typeof opts.redirectTo === "string") return opts.redirectTo;
  return opts.endpoint
    ? settingsEndpointReturnPath(opts.endpoint)
    : SETTINGS_PATH;
};

/** The flash form id of a handler's endpoint, when it has one. */
const formIdOf = (
  endpoint: SettingsEndpointName | undefined,
): string | undefined => (endpoint ? settingsFormId(endpoint) : undefined);

/** Build a route wrapper that provides auth + errorPage for the given path.
 * It defaults to owner-only. Pass a wider policy for pages other roles can
 * save. */
const wrapRoute = (path: string, auth: AuthPolicy<"form"> = OWNER_FORM) => {
  const mkErrorPage =
    (_session: AuthSession) =>
    (error: string, formId?: string, status?: number): Response =>
      errorRedirect(path, error, formId, status);
  return (handler: SettingsFormHandler) =>
    (request: Request): Promise<Response> =>
      withAuth(request, auth, (session, form) =>
        handler(form, mkErrorPage(session), session),
      );
};

/** Owner auth form route for one settings page — errors land on that page. */
export const settingsPageRoute = (page: SettingsPageKey) =>
  wrapRoute(settingsPagePath(page));

export const settingsChanged = (path: string, formId: string): Response =>
  errorRedirect(
    path,
    staleEditMessage(t("error.settings_changed")),
    formId,
    409,
  );

/** A success message beside one form on a settings page. */
export const settingsPageOk = (
  page: SettingsPageKey,
  message: string,
  formId: string,
): Response => ok(settingsPagePath(page), message, { formId });

/** A success message that carries a result for the form on a settings page. */
export const settingsPageResultOk = (
  page: SettingsPageKey,
  message: string,
  formId: string,
  result: string,
): Response => ok(settingsPagePath(page), message, { formId, result });

export const withSettingsFields =
  (
    endpoint: SettingsEndpointName | undefined,
    handler: SettingsFormHandler,
  ): SettingsFormHandler =>
  (form, errorPage, session) => {
    const fields = endpoint ? settingsFormFields(endpoint) : [];
    stripSensitiveSavedFields(fields);
    const error = formFieldError(form, fields);
    return error
      ? errorPage(error, formIdOf(endpoint))
      : handler(form, errorPage, session);
  };

/** Owner auth POST that runs a "test connection" function and returns its
 * result as JSON. Shared by the Stripe/Square/SumUp settings test buttons. */
const testRoute = (testFn: () => Promise<unknown>) =>
  gatedPost(OWNER_FORM)(async () => jsonResponse(await testFn()));

/** Run an optional validator, then continue only when it accepts the value. */
const afterValidation = async <T>(
  validate: ValidateFn<T> | undefined,
  value: T,
  errorPage: ErrorPageFn,
  formId: string | undefined,
  onValid: () => Promise<Response>,
): Promise<Response> => {
  const invalid = await mapValidationError(
    validate && (() => validate(value)),
    (error) => errorPage(error, formId),
  );
  if (invalid) return invalid;
  return onValid();
};

/** Wrap a SettingsFormHandler as a complete route handler with auth */
const asRoute = (
  opts: RedirectOpts,
  handler: SettingsFormHandler,
): RequestRoute => wrapRoute(pathFor(opts), opts.auth)(handler);

/** Wrap a "config → handler" builder into its convenience route form: the one
 * config drives both the handler and the auth + redirect wiring. */
const routedSettings =
  <C extends RedirectOpts>(toHandler: (cfg: C) => SettingsFormHandler) =>
  (cfg: C): RequestRoute =>
    asRoute(cfg, toHandler(cfg));

// ── Core: createSettingsHandler ─────────────────────────────────────

type SettingsMessage<T> =
  | { label: string; log?: undefined }
  | { label?: never; log: (value: T) => string };

type SettingsSaveConfig<T> = RedirectOpts &
  SettingsMessage<T> & {
    /** Validate the value. Return error string or null if valid. */
    validate?: ValidateFn<T> | undefined;
    taskName?: string | undefined;
  };

type SettingsHandlerConfig<T> = SettingsSaveConfig<T> & {
  /** Extract the value from form data */
  extract: (form: FormParams) => T;
  save: (value: T) => SaveResult;
};

const validatedSettings =
  <C extends RedirectOpts>(build: (cfg: C) => SettingsFormHandler) =>
  (cfg: C): SettingsFormHandler =>
    withSettingsFields(cfg.endpoint, build(cfg));

/** An unrelated edit is safe only if the atomic task claim still sees
 * the same revision as the snapshot that matched the form. */
const taskRevision = (form: FormParams): number | null => {
  const review = reviewedSettings(form);
  const group = groupForAction.get(
    normalizePath(getRequestTrace()?.route ?? ""),
  );
  const current = getCacheState();
  return group && reviewMatches(group, review, current)
    ? current.version
    : review.version;
};

const formTask = <T>(
  taskName: string,
  form: FormParams,
  work: () => Promise<T>,
): ReturnType<typeof settings.withCurrentTask<T>> =>
  settings.withCurrentTask(taskName, work, taskRevision(form));

/** A stale version or a busy task blocks the save before it starts. */
const runSave = async <T>(
  cfg: SettingsHandlerConfig<T>,
  value: T,
  form: FormParams,
) => {
  const taskName =
    cfg.taskName ??
    (form.has("settingsOriginal") && cfg.endpoint !== "smsGateway"
      ? cfg.endpoint
      : undefined);
  const save = () => Promise.resolve(cfg.save(value));
  if (!taskName) return save();
  const task = await formTask(taskName, form, save);
  return task.ok ? task.value : { error: task.error, status: 409 };
};

const settingsValueHandler =
  <T = string>(cfg: SettingsHandlerConfig<T>): SettingsFormHandler =>
  async (form, errorPage) => {
    const value = cfg.extract(form);
    const flashFormId = formIdOf(cfg.endpoint);
    return afterValidation(
      cfg.validate,
      value,
      errorPage,
      flashFormId,
      async () => {
        const refusal = await runSave(cfg, value, form);
        if (refusal)
          return errorPage(refusal.error, flashFormId, refusal.status);
        const msg = cfg.log ? cfg.log(value) : `${cfg.label} updated`;
        await logActivity(msg);
        return redirect(
          pathFor(cfg),
          msg,
          true,
          flashFormId ? { formId: flashFormId } : undefined,
        );
      },
    );
  };

const createSettingsHandler = <T = string>(
  cfg: SettingsHandlerConfig<T>,
): SettingsFormHandler => validatedSettings(settingsValueHandler<T>)(cfg);

/** Convenience: createSettingsHandler + route wrapping */
const settingsHandler: <T = string>(
  cfg: SettingsHandlerConfig<T>,
) => RequestRoute = routedSettings(createSettingsHandler);

/** Convenience: route wrapping around a `#shared/forms` `validateForm` parse. */
const settingsFormRouteHandler = <T>(
  cfg: SettingsSaveConfig<T> & {
    parse: (form: FormParams) => ValidationResult<T>;
    save: SaveFn<T>;
  },
): RequestRoute =>
  asRoute(cfg, (form, errorPage, session) => {
    const parsed = cfg.parse(form);
    if (!parsed.valid) return errorPage(parsed.error, formIdOf(cfg.endpoint));
    return settingsValueHandler({
      ...cfg,
      extract: () => parsed.values,
      save: (value) => cfg.save(value, form),
    })(form, errorPage, session);
  });

// ── Specialization: toggleHandler ───────────────────────────────────

/** The base that every field-save config shares: the endpoint, the form
 * field name, its label, and how to persist the value. */
type SavableFieldConfig<T> = RedirectOpts & {
  field: string;
  label: string;
  save: (value: T) => Promise<void> | void;
};

type ToggleConfig = SavableFieldConfig<boolean>;

/** A ticked on/off box posts `true`. Any other value, or none, means off. */
const isTicked = (form: FormParams, field: string): boolean =>
  form.get(field) === "true";

/** The activity log line of an on/off setting. */
const toggleMessage = (label: string, on: boolean): string =>
  `${label} ${on ? "enabled" : "disabled"}`;

const toggleHandler = (cfg: ToggleConfig): SettingsFormHandler =>
  createSettingsHandler<boolean>({
    ...withoutLabel(cfg),
    extract: (form) => isTicked(form, cfg.field),
    log: (v) => toggleMessage(cfg.label, v),
  });

/** Convenience: toggleHandler + route wrapping */
const settingsToggle: (cfg: ToggleConfig) => RequestRoute =
  routedSettings(toggleHandler);

// ── Shared field config base ─────────────────────────────────────────

type FieldConfig = SavableFieldConfig<string> & {
  validate?: ValidateFn<string> | undefined;
};

const withoutLabel = <T extends { label: string }>(
  config: T,
): Omit<T, "label"> => {
  const { label: _, ...rest } = config;
  return rest;
};

// ── Secret field helpers ────────────────────────────────────────────

/**
 * Apply a masked-secret field to its updater.
 * - provided → set the new value
 * - unchanged → leave the stored value as-is
 * - cleared → no-op by default, so blanking a field cannot silently wipe a
 *   credential a handler still treats as required (and whose provider stays
 *   selected). Pass `clearable: true` for genuinely optional secrets whose
 *   empty submission will store `""` (for example the SMS gateway
 *   credentials).
 */
const saveSecret = async (
  field: SecretFieldResult,
  update: (value: string) => Promise<void>,
  opts: { clearable?: boolean } = {},
): Promise<void> => {
  if (field.action === "provided") return update(field.value);
  if (opts.clearable && field.action === "cleared") return update("");
};

type SecretFieldConfig = FieldConfig & {
  endpoint: SettingsEndpointName;
};

const secretFieldHandler = validatedSettings<SecretFieldConfig>(
  (cfg) => async (form, errorPage) => {
    const field = processSecretField(form, cfg.field);
    const to = pathFor(cfg);
    const formId = settingsFormId(cfg.endpoint);
    const formOpts = { formId };

    if (field.action === "unchanged") {
      return redirect(
        to,
        t("success.secret_unchanged", { label: cfg.label }),
        true,
        formOpts,
      );
    }

    if (field.action === "cleared") {
      return errorPage(`${cfg.label} is required`, formId);
    }

    return afterValidation(
      cfg.validate,
      field.value,
      errorPage,
      formId,
      async () => {
        await cfg.save(field.value);
        await logActivity(`${cfg.label} configured`);
        return redirect(
          to,
          t("success.secret_updated", { label: cfg.label }),
          true,
          formOpts,
        );
      },
    );
  },
);

/** Convenience: secretFieldHandler + route wrapping */
const settingsSecret: (cfg: SecretFieldConfig) => RequestRoute =
  routedSettings(secretFieldHandler);

// ── Exports ─────────────────────────────────────────────────────────

export type {
  ErrorPageFn,
  SaveFn,
  SecretFieldConfig,
  SettingsFormHandler,
  SettingsHandlerConfig,
  ToggleConfig,
  ValidateFn,
};
/** The lower-level factories are exported as the unit seams for the
 *  settings-handler tests. Production routes use the wrapped forms below. */
export {
  createSettingsHandler,
  formTask,
  saveSecret,
  secretFieldHandler,
  settingsFormRouteHandler,
  settingsHandler,
  settingsSecret,
  settingsToggle,
  testRoute,
  toggleHandler,
  toggleMessage,
};
