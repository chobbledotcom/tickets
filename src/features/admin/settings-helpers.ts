/**
 * Admin form helpers — composable utilities to reduce boilerplate
 * in admin route handlers that follow the extract → validate → save →
 * logActivity → redirect pattern.
 *
 * The convenience functions (settingsHandler, settingsToggle, etc.)
 * return complete route handlers with auth wrapping baked in.
 * The lower-level composable functions (createSettingsHandler, etc.)
 * return SettingsFormHandler for use with settingsRoute/advancedSettingsRoute.
 */

import { logActivity } from "#db/activity-log.ts";
import { isMaskSentinel } from "#db/settings/mask.ts";
import { settings } from "#db/settings.ts";
import { isOneOf } from "#fp";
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
import type { FormParams } from "#shared/form-data.ts";
import { formFieldError } from "#shared/forms/constraints.ts";
import { mapValidationError } from "#shared/optional-validate.ts";
import type { RequestRoute, ResponseHandler } from "#shared/response-steps.ts";
import {
  SETTINGS_ENDPOINTS,
  type SettingsEndpointName,
  type SettingsPage,
  settingsFormId,
} from "#shared/settings/endpoints.ts";
import { settingsFormFields } from "#shared/settings/forms.ts";

// ── Types ───────────────────────────────────────────────────────────

type ErrorPageFn = ResponseHandler<[error: string, formId?: string]>;

type SettingsFormHandler = ResponseHandler<
  [form: FormParams, errorPage: ErrorPageFn, session: AuthSession]
>;

type ValidateFn<T> = (value: T) => string | null | Promise<string | null>;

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

const PAGE_PATHS: Record<SettingsPage, string> = {
  advanced: adminPattern("settingsAdvanced"),
  main: SETTINGS_PATH,
};

const endpointPagePath = (endpoint: SettingsEndpointName): string =>
  PAGE_PATHS[SETTINGS_ENDPOINTS[endpoint].page];

const pathFor = (opts: RedirectOpts): string => {
  if (typeof opts.redirectTo === "string") return opts.redirectTo;
  return opts.endpoint ? endpointPagePath(opts.endpoint) : SETTINGS_PATH;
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
    (error: string, formId?: string): Response =>
      errorRedirect(path, error, formId);
  return (handler: SettingsFormHandler) =>
    (request: Request): Promise<Response> =>
      withAuth(request, auth, (session, form) =>
        handler(form, mkErrorPage(session), session),
      );
};

/** Owner auth form route — errors redirect to /admin/settings */
const settingsRoute = wrapRoute(SETTINGS_PATH);

export const withSettingsFields =
  (
    endpoint: SettingsEndpointName | undefined,
    handler: SettingsFormHandler,
  ): SettingsFormHandler =>
  (form, errorPage, session) => {
    const fields = endpoint ? settingsFormFields(endpoint) : [];
    const error = formFieldError(form, fields);
    return error
      ? errorPage(error, formIdOf(endpoint))
      : handler(form, errorPage, session);
  };

/** Owner auth form route — errors redirect to /admin/settings-advanced */
const advancedSettingsRoute = wrapRoute(PAGE_PATHS.advanced);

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

/** Where the handler's value comes from: a custom `extract` function (with
 * the form field name as optional metadata), or just the field name. A plain
 * string setting's field name doubles as the extract. */
type SettingsValueSource<T> =
  | {
      /** Extract the value from form data */
      extract: (form: FormParams) => T;
      /** Form field name (metadata only when `extract` is custom) */
      field?: string | undefined;
    }
  | {
      extract?: undefined;
      /** Form field name — also the default extract (`form.getString`) */
      field: [T] extends [string] ? string : never;
    };

type SettingsHandlerConfig<T> = RedirectOpts &
  SettingsMessage<T> &
  SettingsValueSource<T> & {
    /** Validate the value. Return error string or null if valid. */
    validate?: ValidateFn<T> | undefined;
    /** Persist the value */
    save: (value: T) => Promise<void> | void;
    taskName?: string | undefined;
  };

const validatedSettings =
  <C extends RedirectOpts>(build: (cfg: C) => SettingsFormHandler) =>
  (cfg: C): SettingsFormHandler =>
    withSettingsFields(cfg.endpoint, build(cfg));

const settingsValueHandler =
  <T = string>(cfg: SettingsHandlerConfig<T>): SettingsFormHandler =>
  async (form, errorPage) => {
    const value =
      cfg.extract !== undefined
        ? cfg.extract(form)
        : // `extract` can be omitted only for a plain string setting that
          // names its `field` (see SettingsValueSource), so the named
          // field's string is the value.
          (form.getString(cfg.field) as T);
    const flashFormId = formIdOf(cfg.endpoint);
    return afterValidation(
      cfg.validate,
      value,
      errorPage,
      flashFormId,
      async () => {
        if (cfg.taskName) {
          const task = await settings.withCurrentTask(
            cfg.taskName,
            () => Promise.resolve(cfg.save(value)),
            form.getOptionalInt("settingsVersion"),
          );
          if (!task.ok) return errorPage(task.error, flashFormId);
        } else await cfg.save(value);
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

// ── Specialization: toggleHandler ───────────────────────────────────

/** The base that every field-save config shares: the endpoint, the form
 * field name, its label, and how to persist the value. */
type SavableFieldConfig<T> = RedirectOpts & {
  field: string;
  label: string;
  save: (value: T) => Promise<void> | void;
};

type ToggleConfig = SavableFieldConfig<boolean>;

const toggleHandler = (cfg: ToggleConfig): SettingsFormHandler =>
  createSettingsHandler<boolean>({
    ...withoutLabel(cfg),
    extract: (form) => form.get(cfg.field) === "true",
    log: (v) => `${cfg.label} ${v ? "enabled" : "disabled"}`,
  });

/** Convenience: toggleHandler + route wrapping */
const settingsToggle: (cfg: ToggleConfig) => RequestRoute =
  routedSettings(toggleHandler);

// ── Specialization: choiceHandler ───────────────────────────────────

/** One radio group: the values it offers, and the message for any other. */
type ChoiceConfig<Value extends string> = SavableFieldConfig<Value> & {
  invalidKey: string;
  values: readonly Value[];
};

const choiceHandler = <Value extends string>({
  field,
  invalidKey,
  label,
  save,
  values,
  ...location
}: ChoiceConfig<Value>): SettingsFormHandler =>
  createSettingsHandler<string>({
    ...location,
    extract: (form) => form.getString(field),
    log: (value) => `${label} set to ${value}`,
    // validate refuses every value outside `values`.
    save: (value) => save(value as Value),
    validate: (value) => (isOneOf(values)(value) ? null : t(invalidKey)),
  });

/** Convenience: choiceHandler + route wrapping */
const settingsChoice = <Value extends string>(
  cfg: ChoiceConfig<Value>,
): RequestRoute => routedSettings(choiceHandler<Value>)(cfg);

// ── Shared field config base ─────────────────────────────────────────

type FieldConfig = SavableFieldConfig<string> & {
  validate?: ValidateFn<string> | undefined;
};

// ── Specialization: clearableFieldHandler ───────────────────────────

type ClearableFieldConfig = FieldConfig;

const clearableFieldHandler = (
  cfg: ClearableFieldConfig,
): SettingsFormHandler =>
  createSettingsHandler<string>({
    ...withoutLabel(cfg),
    extract: (form) => form.getString(cfg.field),
    log: (v) => (v === "" ? `${cfg.label} cleared` : `${cfg.label} updated`),
    validate: (value) => {
      if (value === "") return null;
      return cfg.validate ? cfg.validate(value) : null;
    },
  });

const withoutLabel = <T extends { label: string }>(
  config: T,
): Omit<T, "label"> => {
  const { label: _, ...rest } = config;
  return rest;
};

/** Convenience: clearableFieldHandler + route wrapping */
const settingsClearable: (cfg: ClearableFieldConfig) => RequestRoute =
  routedSettings(clearableFieldHandler);

// ── Secret field helpers ────────────────────────────────────────────

/**
 * Result of processing a secret form field.
 * - "unchanged": sentinel detected → keep existing value
 * - "cleared": empty value submitted → caller decides
 * - "provided": new non-empty value submitted → update
 */
type SecretFieldResult =
  | { action: "unchanged" }
  | { action: "cleared" }
  | { action: "provided"; value: string };

/** Extract and classify a secret field from a form submission. */
const processSecretField = (
  form: FormParams,
  fieldName: string,
): SecretFieldResult => {
  const raw = form.getString(fieldName);
  if (isMaskSentinel(raw)) return { action: "unchanged" };
  if (!raw) return { action: "cleared" };
  return { action: "provided", value: raw };
};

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
  ClearableFieldConfig,
  ErrorPageFn,
  SecretFieldConfig,
  SecretFieldResult,
  SettingsFormHandler,
  SettingsHandlerConfig,
  ToggleConfig,
};
export {
  advancedSettingsRoute,
  clearableFieldHandler,
  createSettingsHandler,
  processSecretField,
  SETTINGS_PATH,
  saveSecret,
  secretFieldHandler,
  settingsChoice,
  settingsClearable,
  settingsHandler,
  settingsRoute,
  settingsSecret,
  settingsToggle,
  testRoute,
  toggleHandler,
};
