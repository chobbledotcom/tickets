// effects: pure
/**
 * Custom JSX runtime for server-side HTML string generation
 * No React required - just compiles JSX to string concatenation
 */

import { escapeHtml } from "#jsx/escape-html.ts";

/**
 * Wrapper for HTML that should not be escaped.
 * Has toString() so it works seamlessly in string contexts.
 */
export class SafeHtml {
  constructor(public html: string) {}
  /**
   * @unread-fields dynamic-read: Template string interpolation invokes SafeHtml.toString
   * implicitly during JSX rendering.
   */
  toString(): string {
    return this.html;
  }
}

/** Child types that can be rendered */
export type Child =
  | string
  | number
  | boolean
  | null
  | undefined
  | SafeHtml
  | Child[];

/** HTML attribute types.
 * Every optional attribute explicitly allows `undefined` so callers can pass a
 * possibly-absent value (e.g. `id={field.id}`) under exactOptionalPropertyTypes
 * — `renderAttr` already treats `undefined` as "omit this attribute". */
interface HtmlAttributes {
  action?: string | undefined;
  alt?: string | undefined;
  charset?: string | undefined;
  checked?: boolean | undefined;
  children?: Child;
  class?: string | undefined;
  cols?: string | number | undefined;
  colspan?: string | number | undefined;
  content?: string | undefined;
  disabled?: boolean | undefined;
  for?: string | undefined;
  href?: string | undefined;
  // Common HTML attributes
  id?: string | undefined;
  lang?: string | undefined;
  max?: number | string | undefined;
  method?: string | undefined;
  min?: number | string | undefined;
  name?: string | undefined;
  pattern?: string | undefined;
  placeholder?: string | undefined;
  readonly?: boolean | undefined;
  rel?: string | undefined;
  required?: boolean | undefined;
  rows?: string | number | undefined;
  rowspan?: string | number | undefined;
  src?: string | undefined;
  style?: string | undefined;
  target?: string | undefined;
  title?: string | undefined;
  type?: string | undefined;
  value?: string | number | undefined;
  // Allow any other attributes
  [key: string]: Child | string | number | boolean | null | undefined;
}

/** JSX type declarations */
declare global {
  namespace JSX {
    type Element = SafeHtml;
    interface IntrinsicElements {
      [elemName: string]: HtmlAttributes;
    }
    interface ElementChildrenAttribute {
      children: Child;
    }
  }
}

/** Void elements that should not have closing tags.
 * Frozen so the renderer's global void-element rules can't be mutated by an
 * importer (the table is exported only so tests can enumerate it). */
export const VOID_ELEMENTS: Readonly<Record<string, true>> = Object.freeze({
  area: true,
  base: true,
  br: true,
  col: true,
  embed: true,
  hr: true,
  img: true,
  input: true,
  link: true,
  meta: true,
  param: true,
  source: true,
  track: true,
  wbr: true,
});

const isSafeHtml = (value: unknown): value is SafeHtml =>
  value instanceof SafeHtml;

type Props = Record<string, unknown> & { children?: Child };
type Component = (props: Props) => SafeHtml | string;

const renderChild = (child: Child): string => {
  if (child === null || child === undefined || child === false) return "";
  if (child === true) return "";
  if (isSafeHtml(child)) return child.html;
  if (Array.isArray(child)) return child.map(renderChild).join("");
  return escapeHtml(String(child));
};

const renderAttr = (key: string, value: unknown): string => {
  if (value === null || value === undefined || value === false) return "";
  if (value === true) return ` ${key}`;
  return ` ${key}="${escapeHtml(String(value))}"`;
};

/**
 * JSX factory function - transforms JSX elements to HTML strings
 */
export const jsx = (tag: string | Component, props: Props | null): SafeHtml => {
  const { children, ...attrs } = props ?? {};

  // Fragment fast-path: pass through single SafeHtml child without re-wrapping
  if (tag === Fragment) {
    return isSafeHtml(children)
      ? children
      : new SafeHtml(renderChild(children));
  }

  // Component function - call it with props
  if (typeof tag === "function") {
    const result = tag({ ...attrs, children });
    return isSafeHtml(result) ? result : new SafeHtml(result);
  }

  // Build attributes string
  const attrStr = Object.entries(attrs)
    .map(([k, v]) => renderAttr(k, v))
    .join("");

  // Void elements (self-closing)
  if (VOID_ELEMENTS[tag]) {
    return new SafeHtml(`<${tag}${attrStr}>`);
  }

  // Regular elements
  const childStr = renderChild(children);
  return new SafeHtml(`<${tag}${attrStr}>${childStr}</${tag}>`);
};

// JSX runtime exports (used by TypeScript's JSX transform)
export { jsx as jsxDEV, jsx as jsxs };

/**
 * Fragment - just renders children without wrapper
 */
export const Fragment = ({ children }: Props): string => renderChild(children);

/**
 * Raw HTML insertion (use sparingly, bypasses escaping)
 * For pre-escaped content like rendered form fields
 */
export const Raw = ({ html }: { html: string }): SafeHtml => new SafeHtml(html);
