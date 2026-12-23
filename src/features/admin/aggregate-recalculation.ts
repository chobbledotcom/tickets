import { pageGuardFor, withAuth } from "#routes/auth.ts";
import { htmlResponse, notFoundResponse, redirect } from "#routes/response.ts";
import { formPolicyAt } from "#routes/route-gates.ts";
import { adminDestinationAt } from "#shared/admin-surface.ts";
import { getFlash } from "#shared/flash-context.ts";
import type { FormParams } from "#shared/form-data.ts";
import type { Field } from "#shared/forms/field.ts";
import {
  type ValidationResult,
  validateForm,
} from "#shared/forms/validation.ts";
import { RECALCULATE_FIELD_NAME } from "#shared/recalculate-fields.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";
import { errorResult } from "#shared/result.ts";
import type { AdminSession } from "#types";

type AggregateParseResult<T> =
  | { input: T | null; ok: true }
  | { error: string; ok: false };

export const parseEditableAggregateForm = <TValues>(
  form: FormParams,
  fields: Field[],
): AggregateParseResult<TValues> => {
  if (!fields.some((field) => form.has(field.name))) {
    return { input: null, ok: true };
  }
  const result: ValidationResult<TValues> = validateForm<TValues>(form, fields);
  return result.valid
    ? { input: result.values, ok: true }
    : errorResult(result.error);
};

export const selectedRecalculationFields = <T extends string>(
  form: FormParams,
  allowed: readonly [T, ...T[]],
): T[] => {
  const selection = form.getRepeatedPicklist(RECALCULATE_FIELD_NAME, allowed);
  if (!selection.ok) {
    throw new Error(`Invalid recalculation field: ${selection.error}`);
  }
  return selection.value;
};

/**
 * The shared aggregate-recalculation POST flow, identical for listings,
 * modifiers, and answers. Read the selected fields. Re-render the page with a
 * "choose a field" message when none are ticked. Otherwise reset those
 * aggregates, log the action, and redirect to the entity's edit page. Each
 * caller supplies the parts that differ as closures over its loaded entity, so
 * the divergent auth/load wrappers stay at the call site.
 */
export const runRecalculatePost = async <T extends string>(config: {
  form: FormParams;
  fields: readonly [T, ...T[]];
  /** Re-render the recalculate page with the "choose a field" error. */
  renderChoose: ResponseHandler;
  reset: (selected: T[]) => Promise<number>;
  log: () => Promise<unknown>;
  successPath: string;
  successMessage: string;
}): Promise<Response> => {
  const selected = selectedRecalculationFields(config.form, config.fields);
  if (selected.length === 0) return config.renderChoose();
  const changed = await config.reset(selected);
  if (changed === 0) return notFoundResponse();
  await config.log();
  return redirect(config.successPath, config.successMessage, true);
};

type RecalculatePage<TEntity, TSnapshot, TSession> = (
  entity: TEntity,
  snapshot: TSnapshot,
  session: TSession,
  error?: string,
  success?: string,
) => string;

export const createRecalculatePageRenderer =
  <TEntity, TSnapshot, TSession>(
    snapshot: (entity: TEntity) => Promise<TSnapshot | null>,
    page: RecalculatePage<TEntity, TSnapshot, TSession>,
  ) =>
  async (
    entity: TEntity,
    session: TSession,
    error?: string,
    success?: string,
  ): Promise<Response> => {
    const values = await snapshot(entity);
    return values === null
      ? notFoundResponse()
      : htmlResponse(
          page(entity, values, session, error, success),
          error ? 400 : 200,
        );
  };

/** The GET + POST handlers one aggregate-recalculation route record exposes. */
type RecalculateHandlers<ID> = {
  get: (request: Request, id: ID) => Promise<Response>;
  post: (request: Request, id: ID) => Promise<Response>;
};

/** One recalculate route handler, fed the id its route names. */
export const recalculateRoute =
  <ID>(handler: (request: Request, id: ID) => Promise<Response>) =>
  <Param extends string>(param: Param) =>
  (request: Request, params: Record<Param, ID>): Promise<Response> =>
    handler(request, params[param]);

/**
 * Build the GET + POST route handlers for one entity's aggregate-recalculation
 * page, identical for listings and modifiers. GET loads the entity and renders
 * the page with the current flash. POST runs {@link runRecalculatePost}
 * against it. Each caller supplies its own id-keyed loader (404 when the id
 * is missing or unknown), field set, and reset step. The remaining bits vary
 * by entity kind: the logged line and the success redirect.
 */
export const createRecalculateHandlers = <T, F extends string, ID>(config: {
  /** The route this pair serves, whose declaration names the audience. */
  pattern: string;
  withEntity: (
    id: ID,
  ) => (handler: ResponseHandler<[entity: T]>) => Promise<Response>;
  render: (
    entity: T,
    session: AdminSession,
    error?: string,
    success?: string,
  ) => Promise<Response>;
  fields: readonly [F, ...F[]];
  entityId: (entity: T) => number;
  reset: (entityId: number, selected: F[]) => Promise<number>;
  log: (entity: T) => Promise<unknown>;
  successPath: (entity: T) => string;
  successMessage: string;
  chooseMessage: string;
}): RecalculateHandlers<ID> => ({
  get: (request, id) =>
    pageGuardFor(adminDestinationAt(config.pattern))(request, (session) =>
      config.withEntity(id)((entity) => {
        const flash = getFlash();
        return config.render(entity, session, flash.error, flash.success);
      }),
    ),
  post: (request, id) =>
    withAuth(request, formPolicyAt(config.pattern), (session, form) =>
      config.withEntity(id)((entity) =>
        runRecalculatePost({
          fields: config.fields,
          form,
          log: () => config.log(entity),
          renderChoose: () =>
            config.render(entity, session, config.chooseMessage),
          reset: (selected) => config.reset(config.entityId(entity), selected),
          successMessage: config.successMessage,
          successPath: config.successPath(entity),
        }),
      ),
    ),
});
