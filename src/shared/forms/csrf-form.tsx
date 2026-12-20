// effects: pure
import { settingsRead } from "#db/settings/read.ts";
import type { Child } from "#jsx/jsx-runtime.ts";
import {
  flashConsumed,
  getFlash,
  getFlashFormId,
} from "#shared/flash-context.ts";
import { Flash } from "#shared/forms/flash.tsx";
import {
  appendIframeParam,
  getCurrentCsrfToken,
} from "#shared/request-context.ts";
import { needsSettingsVersion } from "#shared/settings/endpoints.ts";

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
    {needsSettingsVersion(action) && (
      <input
        name="settingsVersion"
        type="hidden"
        value={settingsRead.version}
      />
    )}
    {rest.id && rest.id === getFlashFormId() && !flashConsumed() && (
      <Flash error={getFlash().error} success={getFlash().success} />
    )}
    {children}
  </form>
);
