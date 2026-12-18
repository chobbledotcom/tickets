/**
 * Admin form helpers — composable utilities to reduce boilerplate
 * in admin route handlers that follow the extract → validate → save →
 * logActivity → redirect pattern.
 *
 * The convenience functions (settingsHandler, settingsToggle, etc.)
 * return complete route handlers with auth wrapping baked in.
 * The lower-level composable functions (createSettingsHandler, etc.)
 * return SettingsFormHandler for use with settingsPost.
 */

import { logActivity } from "#db/activity-log.ts";
import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import { type AuthPolicy, type AuthSession, gatedPost } from "#routes/auth.ts";
import { errorRedirect, redirect } from "#routes/response.ts";
import { formPolicyAt } from "#routes/route-gates.ts";
import { adminPattern } from "#shared/admin-surface.ts";
import type { FormParams } from "#shared/form-data.ts";
import { formFieldError } from "#shared/forms/constraints.ts";
import {
  processSecretField,
  type SecretFieldResult,
} from "#shared/forms/secret.ts";
import type { ValidationResult } from "#shared/forms/validation.ts";
import { mapValidationError } from "#shared/optional-validate.ts";
import { ok } from "#shared/response.ts";
import type { RequestRoute, ResponseHandler } from "#shared/response-steps.ts";
import {
  type SettingsEndpointName,
  settingsEndpointPath,
  settingsEndpointReturnPath,
  settingsFormId,
} from "#shared/settings/endpoints.ts";
import { settingsFormFields } from "#shared/settings/forms.ts";

// ── Types ───────────────────────────────────────────────────────────

type ErrorPageFn = ResponseHandler<[error: string, formId?: string]>;

type SettingsFormHandler = ResponseHandler<
  [form: FormParams, errorPage: ErrorPageFn, session: AuthSession]
>;

type ValidateFn<T> = (value: T) => string | null | Promise<string | null>;

/** Persist the value. A save that can find the stored setting moved since the
 *  form opened returns the message to show, or null when it saved. */
type SaveFn<T> =
  | ((value: T) => Promise<void> | void)
  | ((value: T) => Promise<string | null>);

/** An endpoint supplies its own policy and return page. Other forms can
 * supply a policy when the POST and return page differ. */
type RedirectOpts = {
  endpoint?: SettingsEndpointName | undefined;
  formId?: string;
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

/** Check the declared POST route before the form reads any fields. */
const asRoute = (
  opts: RedirectOpts,
  handler: SettingsFormHandler,
): RequestRoute => {
  const path = pathFor(opts);
  const defaultFormId = opts.formId ?? formIdOf(opts.endpoint);
  const policy = opts.endpoint
    ? formPolicyAt(settingsEndpointPath(opts.endpoint))
    : (opts.auth ?? formPolicyAt(path));
  const errorPage: ErrorPageFn = (error, formId = defaultFormId) =>
    errorRedirect(path, error, formId);
  return gatedPost(policy)((session, form) =>
    handler(form, errorPage, session),
  );
};

/** Return a success message to the form that sent the command. */
export const settingsEndpointOk = (
  endpoint: SettingsEndpointName,
  message: string,
  result?: string,
): Response =>
  ok(settingsEndpointReturnPath(endpoint), message, {
    formId: settingsFormId(endpoint),
    ...(result === undefined ? {} : { result }),
  });

const withSettingsFields =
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

/** A custom settings form shares the route and field checks of a table form. */
export const settingsPost =
  (opts: RedirectOpts) =>
  (handler: SettingsFormHandler): RequestRoute =>
    asRoute(opts, withSettingsFields(opts.endpoint, handler));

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
    save: SaveFn<T>;
    taskName?: string | undefined;
  };

type SettingsHandlerConfig<T> = SettingsSaveConfig<T> & {
  /** Extract the value from form data */
  extract: (form: FormParams) => T;
};

const validatedSettings =
  <C extends RedirectOpts>(build: (cfg: C) => SettingsFormHandler) =>
  (cfg: C): SettingsFormHandler =>
    withSettingsFields(cfg.endpoint, build(cfg));

/** Run the work as the named settings task. The task refuses a form that read
 *  an older settings version than the stored one. */
const formTask = <T>(
  taskName: string,
  form: FormParams,
  work: () => Promise<T>,
): ReturnType<typeof settings.withCurrentTask<T>> =>
  settings.withCurrentTask(
    taskName,
    work,
    form.getOptionalInt("settingsVersion"),
  );

/** Run a settings task and redirect any lock/version refusal to `errorPage`. */
const runFormTask = async (
  taskName: string,
  form: FormParams,
  errorPage: ErrorPageFn,
  work: () => Promise<Response>,
): Promise<Response> => {
  const task = await formTask(taskName, form, work);
  return task.ok ? task.value : errorPage(task.error);
};

/** Run the save, inside the named settings task when there is one. The result
 *  is the message of a refused save. */
const runSave = async <T>(
  cfg: SettingsHandlerConfig<T>,
  value: T,
  form: FormParams,
): Promise<unknown> => {
  if (!cfg.taskName) return await cfg.save(value);
  const task = await formTask(cfg.taskName, form, () =>
    Promise.resolve(cfg.save(value)),
  );
  return task.ok ? task.value : task.error;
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
        if (typeof refusal === "string") return errorPage(refusal, flashFormId);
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
  },
): RequestRoute =>
  asRoute(cfg, (form, errorPage, session) => {
    const parsed = cfg.parse(form);
    if (!parsed.valid) return errorPage(parsed.error, formIdOf(cfg.endpoint));
    return settingsValueHandler({ ...cfg, extract: () => parsed.values })(
      form,
      errorPage,
      session,
    );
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

const toggleHandler = ({ label, ...rest }: ToggleConfig): SettingsFormHandler =>
  createSettingsHandler<boolean>({
    ...rest,
    extract: (form) => isTicked(form, rest.field),
    log: (v) => toggleMessage(label, v),
  });

/** Convenience: toggleHandler + route wrapping */
const settingsToggle: (cfg: ToggleConfig) => RequestRoute =
  routedSettings(toggleHandler);

// ── Shared field config base ─────────────────────────────────────────

type FieldConfig = SavableFieldConfig<string> & {
  validate?: ValidateFn<string> | undefined;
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
  runFormTask,
  saveSecret,
  secretFieldHandler,
  settingsFormRouteHandler,
  settingsHandler,
  settingsSecret,
  settingsToggle,
  toggleHandler,
  toggleMessage,
};
