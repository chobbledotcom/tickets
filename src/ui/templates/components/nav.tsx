// effects: pure
/**
 * The one leveled navigation both site navigations render through: a node and
 * level data model plus a single renderer.
 *
 * Each viewport gets its own correctly-ordered DOM instead of a CSS `order`
 * reshuffle, so tab order and reading order always match what is shown. On
 * desktop the submenu levels nest under the active node of the level above, and
 * the `.admin-nav-group` wrapper is what the grid pins left. On mobile each
 * level follows the top-level row as its own bar.
 */

import type { NavLevel, NavNode } from "#shared/site-pages/types.ts";

/** The class one nav link carries: its active state and its flat-list indent. */
const nodeClassName = (node: NavNode): string | undefined => {
  const classes = [
    ...(node.active ? ["active"] : []),
    ...(node.indent === undefined || node.indent <= 0
      ? []
      : [`nav-indent-${Math.min(node.indent, 3)}`]),
  ];
  return classes.length === 0 ? undefined : classes.join(" ");
};

/** A node as a link — or plain text when its target is not reachable by the
 *  viewer (never render a dead or forbidden link). */
export const NodeLink = ({ node }: { node: NavNode }): JSX.Element =>
  node.live ? (
    <a class={nodeClassName(node)} href={node.href}>
      {node.label}
    </a>
  ) : (
    <span>{node.label}</span>
  );

export const nodeLis = (
  nodes: readonly NavNode[],
  nested: (node: NavNode) => JSX.Element | null = () => null,
): JSX.Element[] =>
  nodes.map((node) => (
    <li class={node.heading === true ? "admin-nav-heading" : undefined}>
      <NodeLink node={node} />
      {nested(node)}
    </li>
  ));

/** Desktop: submenu levels nested recursively. Level `depth` renders beneath
 * the active node of the level above, indenting one step per level. The model
 * never carries an empty level, so every rendered `<ul>` has children. */
const DesktopLevels = ({
  levels,
  depth,
}: {
  levels: readonly NavLevel[];
  depth: number;
}): JSX.Element | null => {
  const level = levels[depth];
  return level === undefined ? null : (
    <ul class="admin-subnav">
      {nodeLis(level.nodes, (node) =>
        node.active ? (
          <DesktopLevels depth={depth + 1} levels={levels} />
        ) : null,
      )}
    </ul>
  );
};

/** A named nav bar built for one `admin-nav--{variant}` layout: give it the
 * accessible name and the `<li>`s (and an optional id) and it renders the bar.
 * The accessible name lets screen-reader users tell the stacked bars apart. */
const navBar =
  (variant: "mobile" | "desktop") =>
  (label: string, lis: JSX.Element[], id?: string): JSX.Element => (
    <nav aria-label={label} class={`admin-nav admin-nav--${variant}`} id={id}>
      <ul>{lis}</ul>
    </nav>
  );

/** One mobile nav bar (the top-level row, or a submenu level beneath it). */
const mobileNavBar = navBar("mobile");

/** The desktop sidebar shell around the top-level `<li>`s. */
const desktopNavShell = navBar("desktop");

/** One mobile bar for each submenu level. */
const mobileLevelBars = (levels: readonly NavLevel[]): JSX.Element[] =>
  levels.map((level) => mobileNavBar(level.label, nodeLis(level.nodes)));

/** Render one whole leveled navigation. `rootLis` builds the top-level row for
 * each viewport. Its `nested` argument supplies the desktop nesting beneath
 * the active root (always null on mobile). Callers that splice fixed links
 * around their nodes stay in control of the row. `id` is the admin nav's
 * `#main-nav` marker — the stylesheet reads it as "this is an admin page", so
 * the public nav must not pass one. The desktop sidebar and the mobile bars
 * share one wrapper so the desktop grid can pin it as a single sticky
 * left-hand column. */
export const leveledNav = (opts: {
  label: string;
  rootLis: (
    nested: (node: NavNode) => JSX.Element | null,
    desktop: boolean,
  ) => JSX.Element[];
  levels: readonly NavLevel[];
  /** Extra mobile bars for a fixed root link's children. Desktop renders those
   *  children beside the root link, so it ignores this list. */
  mobileLevels?: readonly NavLevel[] | undefined;
  id?: string;
}): JSX.Element => (
  <div class="admin-nav-group">
    {desktopNavShell(
      opts.label,
      opts.rootLis(
        (node) =>
          node.active ? <DesktopLevels depth={0} levels={opts.levels} /> : null,
        true,
      ),
      opts.id,
    )}
    {mobileNavBar(
      opts.label,
      opts.rootLis(() => null, false),
    )}
    {mobileLevelBars(opts.mobileLevels ?? [])}
    {mobileLevelBars(opts.levels)}
  </div>
);
