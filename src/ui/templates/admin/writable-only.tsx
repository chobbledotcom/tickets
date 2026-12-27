// effects: pure

import { siteAllowsAction } from "#features/app/action-availability.ts";
import { type Child, SafeHtml } from "#jsx/jsx-runtime.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { SpanOrLink } from "#templates/components/actions.tsx";

// Returns an empty SafeHtml (not null) in read-only mode. The JSX factory
// wraps a component's return value with `new SafeHtml(result)`, so a `null`
// return serialises to the literal text "null" instead of disappearing.
// An empty SafeHtml keeps these controls truly hidden on read-only pages.
export const WritableOnly = ({
  action,
  children,
}: {
  action?: string;
  children: JSX.Element;
}): JSX.Element => {
  const allowed =
    action === undefined ? !isReadOnly() : siteAllowsAction(action, "POST");
  return allowed ? children : new SafeHtml("");
};

export const WritableLink = ({
  children,
  class: className,
  href,
}: {
  children: Child;
  class?: string;
  href: string;
}): JSX.Element => (
  <SpanOrLink
    asSpan={!siteAllowsAction(href, "POST")}
    class={className}
    href={href}
  >
    {children}
  </SpanOrLink>
);

export const WritableDangerLink = ({
  children,
  href,
}: {
  children: Child;
  href: string;
}): JSX.Element => (
  <WritableOnly action={href}>
    <p>
      <a class="danger" href={href}>
        {children}
      </a>
    </p>
  </WritableOnly>
);
