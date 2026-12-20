// effects: pure
import { getCacheState } from "#db/settings/cache-state.ts";
import type { Child } from "#jsx/jsx-runtime.ts";
import {
  flashConsumed,
  getFlash,
  getFlashFormId,
} from "#shared/flash-context.ts";
import { Flash } from "#shared/forms/flash.tsx";
import { getSavedFormData } from "#shared/forms/saved-data.ts";
import { normalizePath } from "#shared/path.ts";
import {
  appendIframeParam,
  currentRequestStore,
  getCurrentCsrfToken,
  getRequestTrace,
} from "#shared/request-context.ts";
import { needsSettingsVersion } from "#shared/settings/endpoints.ts";
import { groupForAction, groupMark } from "#shared/settings/review.ts";

/** Never put the current revision under an older draft. */
const reviewedSettingsFields = (action: string): JSX.Element => {
  const trace = getRequestTrace();
  const draft =
    trace?.method === "POST" && normalizePath(trace.route) === action
      ? getSavedFormData()
      : null;
  const group = groupForAction.get(action);
  const current = getCacheState();
  const version = draft ? draft.getString("settingsVersion") : current.version;
  const original = draft
    ? draft.get("settingsOriginal")
    : group && groupMark(group, current.version, current.values);
  return (
    <>
      <input name="settingsVersion" type="hidden" value={version} />
      {original ? (
        <input name="settingsOriginal" type="hidden" value={original} />
      ) : null}
    </>
  );
};

const reviewedItem = (action: string) => {
  const edit = currentRequestStore()?.reviewedEdit;
  return edit?.action === action ? (
    <input name="reviewedItem" type="hidden" value={edit.original} />
  ) : null;
};

export const CsrfForm = ({
  action,
  children,
  ...rest
}: {
  action: string;
  children?: Child;
  id?: string | undefined;
  class?: string | undefined;
  enctype?: string | undefined;
} & { [key: `data-${string}`]: string | boolean }): JSX.Element => (
  <form
    action={appendIframeParam(action)}
    autocomplete="off"
    method="POST"
    {...rest}
  >
    <input name="csrfToken" type="hidden" value={getCurrentCsrfToken()} />
    {needsSettingsVersion(action) && reviewedSettingsFields(action)}
    {reviewedItem(action)}
    {rest.id && rest.id === getFlashFormId() && !flashConsumed() && (
      <Flash error={getFlash().error} success={getFlash().success} />
    )}
    {children}
  </form>
);
