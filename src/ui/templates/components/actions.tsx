// effects: pure
/**
 * Shared action components: button-styled links, guide links, and inline
 * icons. These standardise the look of primary actions ("Add Listing",
 * "Invite User", "Pay Now") and help links ("…guide") across the app.
 *
 * Icons are served from a static SVG sprite (`/icons.svg`) and referenced via
 * `<use>`, so nothing is bundled into the JS payload.
 */

import { t } from "#i18n";
import type { Child, SafeHtml } from "#jsx/jsx-runtime.ts";
import { ICONS_PATH } from "#shared/asset-paths.ts";

/**
 * Icon ids for the listing type picker cards (the sprite symbols the picker
 * grid shows above each card label). A subset of {@link IconName}.
 */
export type PickerIconName =
  | "calendar-check"
  | "calendar-days"
  | "heart"
  | "key-round"
  | "package"
  | "party-popper"
  | "repeat"
  | "sliders-horizontal"
  | "ticket";

/**
 * Icon ids available in the sprite (src/ui/static/icons.svg).
 * Names match their source icons in Lucide (https://lucide.dev).
 */
export type IconName =
  | PickerIconName
  | "video"
  | "plus"
  | "book-open"
  | "user-plus"
  | "arrow-right"
  | "arrow-left"
  | "credit-card"
  | "hammer"
  | "rotate-ccw"
  | "save"
  | "check"
  | "search"
  | "trash-2"
  | "log-in"
  | "log-out"
  | "shopping-cart"
  | "minus"
  | "x";

/** Visual variants for a button-styled link */
export type BtnVariant = "primary" | "outline" | "secondary";

/** Inline SVG icon sized to the current font (1em), tinted with currentColor */
export const Icon = ({ name }: { name: IconName }): SafeHtml => (
  <svg aria-hidden="true" class="icon" focusable="false">
    <use href={`${ICONS_PATH}#${name}`} />
  </svg>
);

/**
 * A link styled as a button. Use for primary page actions. Pass an optional
 * `icon` and `variant` ("outline"/"secondary").
 */
export const ActionButton = ({
  href,
  icon,
  variant = "primary",
  children,
}: {
  href: string;
  icon?: IconName;
  variant?: BtnVariant;
  children?: Child;
}): SafeHtml => (
  <a class={variant === "primary" ? "btn" : `btn ${variant}`} href={href}>
    {icon ? <Icon name={icon} /> : null}
    <span>{children}</span>
  </a>
);

/**
 * A form submit button with a leading icon. Mirrors {@link ActionButton} for
 * the primary action of a form (e.g. "Save", "Create Listing"). Pass `class`
 * to layer on the existing button modifiers (`secondary`, `danger`, …) and an
 * optional `id` for buttons targeted by client scripts.
 */
export const SubmitButton = ({
  icon,
  class: className,
  disabled,
  id,
  name,
  value,
  children,
}: {
  icon: IconName;
  class?: string;
  disabled?: boolean;
  id?: string;
  /** The form field that the button sends when it submits the form. A form
   *  with one button for each choice names them all the same. */
  name?: string;
  value?: string;
  children?: Child;
}): SafeHtml => (
  <button
    class={className}
    disabled={disabled || undefined}
    id={id}
    name={name}
    type="submit"
    value={value}
  >
    <Icon name={icon} />
    <span>{children}</span>
  </button>
);

/** The form-footer save row: the primary save-icon submit button in its
 * `form-actions` paragraph. Pass the button label as children. */
export const SaveActions = ({ children }: { children?: Child }): SafeHtml => (
  <p class="form-actions">
    <SubmitButton class="primary" icon="save">
      {children}
    </SubmitButton>
  </p>
);

/** The "Save" submit button with the given label. */
const saveButton = (labelKey: string): SafeHtml => (
  <SubmitButton icon="save">{t(labelKey)}</SubmitButton>
);

/** The standard "Save changes" submit button used on admin edit pages. */
export const SaveChangesButton = (): SafeHtml =>
  saveButton("common.save_changes");

/** The "Save" submit button (shorter label than SaveChangesButton). */
export const SaveButton = (): SafeHtml => saveButton("common.save");

/**
 * Render `children` as an inert `<span>` or as an `<a>` link — one markup shape
 * for the "swap a link for plain text" affordances (a disabled button, a
 * read-only page). `asSpan` picks the span; `spanClass` and `title` decorate it.
 */
export const SpanOrLink = ({
  asSpan,
  class: className,
  href,
  spanClass,
  title,
  children,
}: {
  asSpan: boolean;
  class?: string | undefined;
  href: string;
  spanClass?: string | undefined;
  title?: string | undefined;
  children?: Child;
}): SafeHtml =>
  asSpan ? (
    <span class={spanClass} title={title}>
      {children}
    </span>
  ) : (
    <a class={className} href={href} title={title}>
      {children}
    </a>
  );

/**
 * A link that can be disabled. When enabled, renders an `<a>` pointing at
 * `href`. When `disabled`, renders a non-interactive `<span>` carrying
 * `.btn--disabled` (greyed out, not clickable) so the affordance stays visible
 * but inert — the `title` must explain why. Pass `class` to layer on button
 * styling (e.g. "btn") or omit it for a plain link.
 */
export const MaybeButtonLink = ({
  href,
  disabled = false,
  class: className,
  title,
  children,
}: {
  href: string;
  disabled?: boolean;
  class?: string;
  title?: string;
  children?: Child;
}): SafeHtml => (
  <SpanOrLink
    asSpan={disabled}
    class={className}
    href={href}
    spanClass={[className, "btn--disabled"].filter(Boolean).join(" ")}
    title={title}
  >
    {children}
  </SpanOrLink>
);

/**
 * Shared prop shape for an icon-prefixed link: an `href` plus an optional label
 * rendered as the link's body. Used by {@link BackButton} (arrow-left icon)
 * and {@link GuideLink} (book-open icon) — both share the same name/children
 * shape and only differ in the rendered icon and link class. */
type IconLinkProps = {
  href: string;
  children?: Child;
};

/**
 * Build an icon link renderer: takes the link class and icon name, returns a
 * component taking {@link IconLinkProps}. {@link BackButton} and
 * {@link GuideLink} are specialisations that share its anchor-icon-label
 * shape, differing only in class and icon.
 */
const iconLink =
  (
    linkClass: string,
    iconName: IconName,
  ): (({ href, children }: IconLinkProps) => SafeHtml) =>
  ({ href, children }: IconLinkProps): SafeHtml => (
    <a class={linkClass} href={href}>
      <Icon name={iconName} />
      <span>{children}</span>
    </a>
  );

/**
 * A compact, button-styled "Back to …" navigation link. Renders a leading
 * arrow-left icon followed by the label (e.g. "Back to attendee"). Pair the
 * `href` with the destination and pass the label as children — omit the arrow
 * glyph, the icon supplies it.
 */
export const BackButton = iconLink("btn small", "arrow-left");

/**
 * A consistent, understated link to a help/guide section. Renders a book icon
 * followed by the label in muted text.
 */
export const GuideLink = iconLink("guide-link", "book-open");

/** A small video camera link that opens the recorded guide animation in the admin
 * modal. The link falls back to a new tab when the client script is absent. */
export const GuideVideoLink = ({
  href,
  label,
  title,
}: {
  href: string;
  label: string;
  title: string;
}): SafeHtml => (
  <a
    aria-label={label}
    class="guide-video-link"
    data-guide-title={title}
    data-guide-video
    href={href}
    rel="noopener"
    target="_blank"
    title={label}
  >
    <Icon name="video" />
  </a>
);
