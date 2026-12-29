// effects: pure
/**
 * Standardised admin dashboard layout primitives.
 *
 * Designed for entity overview pages and multi-section admin screens:
 * - {@link StatStrip}: compact horizontal bar of key at-a-glance facts.
 * - {@link Panel}: clean bordered card with header, optional action, body,
 *   and optional footer.
 * - {@link RecordSheet}: sticky detail rail beside one reading column that
 *   collapses to one column on narrow screens.
 * - {@link KeyValueList}: dense label/value definition list for metadata.
 */

import { compact } from "#fp";
import type { Child } from "#jsx/jsx-runtime.ts";

/** Shared labelled field inherited by {@link StatItem} and {@link KeyValueItem}. */
type LabelledEntry = {
  label: string;
};

/** One at-a-glance metric or status cell in a {@link StatStrip}. */
export type StatItem = LabelledEntry & {
  /** Optional secondary context line below the main value. */
  detail?: Child;
  value: Child;
};

/** Shared definition-list shell used by {@link StatStrip} and {@link KeyValueList}. */
const renderDefinitionList = <Item extends LabelledEntry>(
  listClass: string,
  itemClass: string,
  items: readonly (Item | null | undefined)[],
  renderValue: (item: Item) => Child,
): JSX.Element | null => {
  const present = compact([...items]);
  if (present.length === 0) return null;
  return (
    <dl class={listClass}>
      {present.map((item) => (
        <div class={itemClass}>
          <dt>{item.label}</dt>
          <dd>{renderValue(item)}</dd>
        </div>
      ))}
    </dl>
  );
};

/** A display value that optionally wraps itself in a link. */
type LinkedEntry = {
  external?: boolean | undefined;
  href?: string | undefined;
  value: Child;
};

/** Render a value as a link when `href` is present, or plain content otherwise. */
export const linkedValue = (item: LinkedEntry): Child =>
  item.href ? (
    <a
      href={item.href}
      {...(item.external ? { rel: "noopener", target: "_blank" } : {})}
    >
      {item.value}
    </a>
  ) : (
    item.value
  );

/** Horizontal strip of compact summary metrics. Returns null when empty. */
/* jscpd:ignore-start -- thin renderDefinitionList wrapper signature */
export const StatStrip = ({
  items,
}: {
  items: readonly (StatItem | null | undefined)[];
}): JSX.Element | null =>
  renderDefinitionList("stat-strip", "stat-item", items, (item) => (
    /* jscpd:ignore-end */
    <>
      <div class="stat-value">{item.value}</div>
      {item.detail !== undefined && item.detail !== null && (
        <div class="stat-detail">{item.detail}</div>
      )}
    </>
  ));

/** Optional header link shown in a {@link Panel} when `href` is present. */
export type PanelAction = {
  href?: string | undefined;
  label: string;
};

/** One bordered card section with an optional header action and footer. */
export const Panel = ({
  action,
  children,
  className,
  flush = false,
  footer,
  id,
  title,
}: {
  action?: PanelAction | undefined;
  children: Child;
  className?: string | undefined;
  /** Remove inner body padding so a table sits flush against the card edges. */
  flush?: boolean;
  footer?: Child;
  id?: string | undefined;
  title: string;
}): JSX.Element => (
  <section class={className ? `panel ${className}` : "panel"} id={id}>
    <header class="panel-header">
      <h3>{title}</h3>
      {action?.href && (
        <div class="panel-action">
          <a href={action.href}>{action.label}</a>
        </div>
      )}
    </header>
    <div class={flush ? "panel-body panel-body--flush" : "panel-body"}>
      {children}
    </div>
    {footer !== undefined && footer !== null && (
      <footer class="panel-footer">{footer}</footer>
    )}
  </section>
);

/** The sidebar sits above the detail column on narrow screens. */
export const RecordSheet = ({
  className,
  document,
  sidebar,
}: {
  className?: string | undefined;
  document: Child;
  sidebar: Child;
}): JSX.Element => (
  <div class={className ? `record-sheet ${className}` : "record-sheet"}>
    <aside class="record-sheet-sidebar">{sidebar}</aside>
    <div class="record-sheet-document">{document}</div>
  </div>
);

/** One label/value entry in a {@link KeyValueList}. */
export type KeyValueItem = LabelledEntry & LinkedEntry;

/** Compact label/value list for entity details and metadata cards. */
export const KeyValueList = ({
  items,
}: {
  items: readonly (KeyValueItem | null | undefined)[];
}): JSX.Element | null =>
  renderDefinitionList("kv-list", "kv-row", items, linkedValue);
