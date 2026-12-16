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
  href: string;
};

export const WritableLink = ({
  children,
  href,
}: WritableLinkProps): JSX.Element => (
  <SpanOrLink asSpan={isReadOnly()} href={href}>
    {children}
  </SpanOrLink>
);

export const ParagraphLink = ({
  children,
  class: className,
  href,
}: WritableLinkProps & { class?: string }): JSX.Element => (
  <p>
    <a class={className} href={href}>
      {children}
    </a>
  </p>
);

export const WritableParagraphLink = (
  props: WritableLinkProps & { class?: string },
): JSX.Element => (
  <WritableOnly>
    <ParagraphLink {...props} />
  </WritableOnly>
);

export const WritableDangerLink = (props: WritableLinkProps): JSX.Element => (
  <WritableParagraphLink {...props} class="danger" />
);
