// effects: pure
/**
 * Shared confirm-page scaffolding for admin "type the name to confirm" pages.
 *
 * Several admin confirmation pages (attendee delete/refund/resend, question
 * delete, etc.) wrap a `<ConfirmForm>` in the standard `<AdminPage>` + `<Flash>`
 * opener, with a leading warning paragraph and a page-specific body. This
 * factors that wrapper out so the scaffolding lives in one place.
 */

import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { Flash } from "#shared/forms/flash.tsx";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { ConfirmForm } from "#templates/components/admin-save-forms.tsx";
import type { AdminSession } from "#types";

/** A translate-key + the args to pass to t(). */
export type TCall = { key: string; args?: Record<string, unknown> };

export type ConfirmPageProps = {
  title: string;
  /** The route that the nav marks for the page. */
  route: AdminDestinationId;
  session: AdminSession;
  error?: string | undefined;
  /** Optional content rendered between AdminPage's header and the Flash/error
   *  notice — used by group-actions to render its back-link to the group page. */
  prefix?: Child;
  /** The ConfirmForm action URL. */
  action: string;
  /** The ConfirmForm submit-button text. */
  buttonText: string;
  /** The ConfirmForm confirmation label (the "type X to confirm" prompt). */
  label: string;
  /** The ConfirmForm identifier shown as the "type this to confirm" target. */
  name: string;
  hiddenFields?: Record<string, string> | undefined;
  returnUrl?: string | undefined;
  /** Whether to render the form with `danger` styling. */
  danger?: boolean | undefined;
  /** Whether to skip the "type the name to confirm" input (just an
   *  are-you-sure button). Pass `false` to disable name confirmation. */
  confirmName?: boolean | undefined;
  /** A blocked confirmation explains the state but offers no submit button. */
  disabled?: boolean | undefined;
  /** Optional leading warning/note paragraph rendered before the body. */
  warning?: Child;
  /** Optional heading + confirm/prompt paragraph block rendered inside the
   *  ConfirmForm (after the warning, before explicit children). Models the
   *  common `<h1/><p><Raw html={t(...)}/></p><p>{t(...)}</p>` body shared by
   *  the holiday/logistics/attendee delete pages. */
  heading?: string;
  /** A `<Raw html={t(...)}/>` paragraph — usually the "this will delete X"
   *  warning rendered through t() so it can interpolate HTML. */
  confirm?: TCall;
  /** A plain-text note between the confirmation and prompt. */
  note?: TCall;
  /** A plain-text confirm prompt paragraph (e.g. "Type the name to confirm"). */
  prompt?: TCall;
  /** Page-specific body inside the ConfirmForm, rendered after the
   *  heading/confirm/prompt block. */
  children?: Child;
};

/** A rendered delete page, as the routes call it. `blocked` is true when
 *  the record refuses the delete, so the page shows no form. */
export type EntityDeletePage<Entity> = (
  entity: Entity,
  session: AdminSession,
  error?: string,
  blocked?: boolean,
) => string;

/** Curried builder for the many admin "delete this X" confirmation pages that
 *  all share the `(entity, session, error?) => ConfirmPage({...})` shape. Pass a
 *  function that turns the entity into the page-specific ConfirmPage props (its
 *  action URL, labels, confirm copy); the returned function binds the viewer's
 *  session and error notice. Keeps the one shared wrapper in one place. */
export const entityDeletePage =
  <Entity,>(
    build: (entity: Entity) => Omit<ConfirmPageProps, "session" | "error">,
  ): EntityDeletePage<Entity> =>
  (entity, session, error, blocked) =>
    ConfirmPage({ ...build(entity), disabled: blocked, error, session });

/* jscpd:ignore-start -- prop-list destructuring coincidence */
export const ConfirmPage = ({
  title,
  route,
  session,
  error,
  prefix,
  action,
  buttonText,
  label,
  name,
  hiddenFields,
  returnUrl,
  danger,
  confirmName,
  disabled,
  warning,
  heading,
  confirm,
  note,
  prompt,
  children,
}: ConfirmPageProps): string =>
  /* jscpd:ignore-end */
  renderAdminPageSpec({
    body: (
      <>
        {prefix}
        <Flash error={error} />
        {!disabled && heading !== undefined && <h1>{heading}</h1>}
        {disabled ? (
          children
        ) : (
          <ConfirmForm
            action={action}
            buttonText={buttonText}
            {...(danger !== undefined ? { danger } : {})}
            {...(confirmName !== undefined ? { confirmName } : {})}
            {...(hiddenFields === undefined ? {} : { hiddenFields })}
            label={label}
            legend={heading ?? title}
            name={name}
            returnUrl={returnUrl}
          >
            {warning}
            {confirm && (
              <p>
                <Raw html={t(confirm.key, confirm.args)} />
              </p>
            )}
            {note && <p>{t(note.key, note.args)}</p>}
            {prompt && <p>{t(prompt.key, prompt.args)}</p>}
            {children}
          </ConfirmForm>
        )}
      </>
    ),
    route,
    session,
    title,
  });
