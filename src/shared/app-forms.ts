import {
  type AuthPolicy,
  type AuthSession,
  formPolicyFor,
  withAuth,
} from "#routes/auth.ts";
import { applyFlash, requireCsrfFormWithMessage } from "#routes/csrf.ts";
import {
  errorRedirect,
  notFoundResponse,
  publicPageResponse,
} from "#routes/response.ts";
import { adminDestinationAt } from "#shared/admin-surface.ts";
import { signCsrfToken } from "#shared/csrf.ts";
import type { Flash } from "#shared/flash-context.ts";
import type { FormParams } from "#shared/form-data.ts";
import type { FormSchema } from "#shared/forms/definition.ts";
import {
  clearSavedFormData,
  stripSensitiveSavedFields,
} from "#shared/forms/saved-data.ts";
import type { ValidationResult } from "#shared/forms/validation.ts";
import type { ParamsRoute, ResponseHandler } from "#shared/response-steps.ts";

export type FormValidator<TValues> = Pick<FormSchema<TValues>, "validate"> &
  Partial<Pick<FormSchema<TValues>, "fields">>;

// ── createAuthedHandler: shared auth + load primitive ─────────────────

/** The authed, context-loaded request passed to a {@link createAuthedHandler}
 * `handle`. Exported so callers can type a specialised handler factory (fixing
 * the params/context generics) over the same shape. */
export type AuthedHandlerArgs<TParams, TContext> = {
  context: TContext;
  form: FormParams;
  params: TParams;
  session: AuthSession;
};

/** Shared auth + load context fields for all authed-form route primitives.
 * Every caller names the form policy its route's declaration gives it. */
export type AuthedBase<TParams, TContext> = {
  /** The form policy, taken from the route's declaration. */
  auth: AuthPolicy<"form">;
  /** Load context after auth. Returning null yields a 404. */
  loadContext?: (
    params: TParams,
    session: AuthSession,
  ) => Promise<TContext | null>;
};

/** The handling step run once auth and any context load passes. */
export type AuthedHandleStep<TParams, TContext> = ResponseHandler<
  [args: AuthedHandlerArgs<TParams, TContext>]
>;

type AuthedHandlerConfig<TParams, TContext> = AuthedBase<TParams, TContext> & {
  /** Handle the authed, loaded request. */
  handle: AuthedHandleStep<TParams, TContext>;
};

/**
 * Authed form handler: CSRF + auth, optional entity load (null → 404), then
 * dispatch to `handle` with the raw form. Shared core used by the passthrough
 * factories (entityFormById, groupFormPost) and createAuthedFormRoute.
 */
export const createAuthedHandler =
  <TParams = Record<string, never>, TContext = void>(
    config: AuthedHandlerConfig<TParams, TContext>,
  ) =>
  (request: Request, params: TParams): Promise<Response> =>
    withAuth<"form">(request, config.auth, async (session, form) => {
      const loaded = config.loadContext
        ? await config.loadContext(params, session)
        : (undefined as TContext);
      if (config.loadContext && loaded === null) return notFoundResponse();
      return config.handle({
        context: loaded as TContext,
        form,
        params,
        session,
      });
    });

/** An authed form route with no params or loaded context:
 * {@link createAuthedHandler} with the form policy the route's declaration
 * gives it. Callers pass only their `handle` step and the pattern. */
export const formHandlerAt =
  (pattern: string) =>
  (
    handle: AuthedHandleStep<Record<string, never>, void>,
  ): ParamsRoute<Record<string, never>> =>
    createAuthedHandler({
      auth: formPolicyFor(adminDestinationAt(pattern)),
      handle,
    });

/** Build an authed route from the shared auth/load config plus its own
 * handling step. The factories that layer more behaviour on top of
 * {@link createAuthedHandler} — typed-form validation below, typed-name
 * confirmation in the admin confirmation module — attach their step here. */
export const authedHandlerWithStep = <TParams, TContext>(
  config: AuthedBase<TParams, TContext>,
  handle: AuthedHandleStep<TParams, TContext>,
): ParamsRoute<TParams> =>
  createAuthedHandler<TParams, TContext>({ ...config, handle });

// ── createAuthedFormRoute: adds schema validation on top ──────────────

type HandlerArgs<TValues, TParams, TContext> = AuthedHandlerArgs<
  TParams,
  TContext
> & {
  values: TValues;
};

type InvalidArgs<TParams, TContext> = AuthedHandlerArgs<TParams, TContext> & {
  error: string;
};

type ErrorRedirectTarget<TParams, TContext> =
  | string
  | ((args: {
      context: TContext;
      form: FormParams;
      params: TParams;
    }) => string);

type InvalidDisposition<TParams, TContext> =
  | {
      errorRedirect: ErrorRedirectTarget<TParams, TContext>;
      formId?: string;
      onInvalid?: never;
    }
  | {
      errorRedirect?: never;
      formId?: never;
      onInvalid: ResponseHandler<[args: InvalidArgs<TParams, TContext>]>;
    };

type FormRouteConfig<TValues, TParams, TContext> = AuthedBase<
  TParams,
  TContext
> &
  InvalidDisposition<TParams, TContext> & {
    /** Transform or override the form before validation (demo overrides, etc.). */
    preprocessForm?: (
      form: FormParams,
      context: TContext,
    ) => FormParams | undefined;
    /** Form validator — static, or built from the loaded context. */
    form:
      | FormValidator<TValues>
      | ((context: TContext) => FormValidator<TValues>);
    onValid: ResponseHandler<[args: HandlerArgs<TValues, TParams, TContext>]>;
  };

const invalidAuthedResponse = <TParams, TContext>(
  config: InvalidDisposition<TParams, TContext>,
  args: InvalidArgs<TParams, TContext>,
): Response | Promise<Response> => {
  if (config.onInvalid) return config.onInvalid(args);
  const path =
    typeof config.errorRedirect === "function"
      ? config.errorRedirect({
          context: args.context,
          form: args.form,
          params: args.params,
        })
      : config.errorRedirect;
  return errorRedirect(path, args.error, config.formId);
};

const resolveForm = <TForm, TContext>(
  formSpec: TForm | ((context: TContext) => TForm),
  context: TContext,
): TForm =>
  typeof formSpec === "function"
    ? (formSpec as (context: TContext) => TForm)(context)
    : formSpec;

const validateRouteForm = <TValues, TContext>(
  formSpec:
    | FormValidator<TValues>
    | ((context: TContext) => FormValidator<TValues>),
  form: FormParams,
  context: TContext,
): ValidationResult<TValues> => resolveForm(formSpec, context).validate(form);

/** Require auth, optionally load context, validate a typed form, then dispatch. */
export const createAuthedFormRoute = <
  TValues,
  TParams = Record<string, never>,
  TContext = void,
>(
  config: FormRouteConfig<TValues, TParams, TContext>,
) =>
  authedHandlerWithStep<TParams, TContext>(
    config,
    ({ context, form: rawForm, params, session }) => {
      const form = config.preprocessForm?.(rawForm, context) ?? rawForm;
      const result = validateRouteForm(config.form, form, context);
      return result.valid
        ? config.onValid({
            context,
            form,
            params,
            session,
            values: result.values,
          })
        : invalidAuthedResponse(config, {
            context,
            error: result.error,
            form,
            params,
            session,
          });
    },
  );

// ── createFormRoute: public CSRF-only (no auth) ───────────────────────

type PublicHandlerArgs<TValues, TParams> = {
  form: FormParams;
  params: TParams;
  values: TValues;
};

type PublicFormRouteConfig<TValues, TParams> = {
  /** Redirect path on invalid form or CSRF failure. */
  errorRedirect: string;
  /** Form schema — static, or per-request builder. */
  form: FormSchema<TValues> | (() => FormSchema<TValues>);
  onValid: ResponseHandler<[args: PublicHandlerArgs<TValues, TParams>]>;
  /** Skip stashing submitted fields on refusal (for capability links). */
  skipStash?: boolean;
};

/** Render a public page that carries a form: sign a CSRF token for it, pick
 * up any flashed message, and return the page HTML. The join page renders the
 * site footer, so its images resolve like every other public page's. The
 * demo-reset page renders no footer and gains nothing from the lookup. The
 * GET-side partner of {@link createFormRoute} (the join and demo-reset pages
 * use both). */
export const publicFormPage = async (
  request: Request,
  render: (flash: Flash) => string,
): Promise<Response> => {
  await signCsrfToken();
  return publicPageResponse(() => render(applyFlash(request)));
};

/** CSRF-only (no auth): validate a typed form, then dispatch. */
export const createFormRoute =
  <TValues, TParams = Record<string, never>>(
    config: PublicFormRouteConfig<TValues, TParams>,
  ) =>
  async (request: Request, params: TParams): Promise<Response> => {
    const scrub = (): void => {
      if (config.skipStash) {
        clearSavedFormData();
        return;
      }
      stripSensitiveSavedFields(resolveForm(config.form, undefined).fields);
    };
    const refuse = (error: string): Response => {
      scrub();
      return errorRedirect(config.errorRedirect, error);
    };
    const csrf = await requireCsrfFormWithMessage(request, refuse);
    if (!csrf.ok) return csrf.response;

    const { form } = csrf;
    const result = validateRouteForm(config.form, form, undefined);
    if (!result.valid) return refuse(result.error);
    if (config.skipStash) clearSavedFormData();
    return config.onValid({ form, params, values: result.values });
  };
