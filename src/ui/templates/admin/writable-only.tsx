// effects: pure
import { type Child, SafeHtml } from "#jsx/jsx-runtime.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { SpanOrLink } from "#templates/components/actions.tsx";

// Returns an empty SafeHtml (not null) in read-only mode. The JSX factory
// wraps a component's return value with `new SafeHtml(result)`, so a `null`
// return serialises to the literal text "null" instead of disappearing.
// An empty SafeHtml keeps these controls truly hidden on read-only pages.
export const WritableOnly = ({
  children,
}: {
  children: JSX.Element;
}): JSX.Element => (isReadOnly() ? new SafeHtml("") : children);

type WritableLinkProps = {
  children: Child;
  class?: string;
  href: string;
};

export const WritableLink = ({
  children,
  class: className,
  href,
}: WritableLinkProps): JSX.Element => (
  <SpanOrLink asSpan={isReadOnly()} class={className} href={href}>
    {children}
  </SpanOrLink>
);

export const WritableParagraphLink = (
  props: WritableLinkProps,
): JSX.Element => (
  <WritableOnly>
    <p>
      <WritableLink {...props} />
    </p>
  </WritableOnly>
);

export const WritableDangerLink = (
  props: Omit<WritableLinkProps, "class">,
): JSX.Element => <WritableParagraphLink {...props} class="danger" />;
