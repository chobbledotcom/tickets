import { inertWindow } from "#test-utils/happy-dom.ts";

interface ServedHtml {
  readonly html: string;
}

export type PageScope = ServedHtml | ParentNode | string;

// Finish the parser window's load event before a synchronous page read can use it.
const window = inertWindow();
await window.happyDOM.waitUntilComplete();
const range = window.document.createRange();
const documents = new WeakMap<ServedHtml, ParentNode>();

const parse = (html: string): ParentNode => {
  // Detached nodes cannot load stylesheets or execute a page's scripts.
  const document = range.createContextualFragment(html);
  // HTML drops one initial newline here. The pinned parser retains it.
  for (const area of document.querySelectorAll("textarea")) {
    if (area.defaultValue.startsWith("\n"))
      area.replaceChildren(area.defaultValue.slice(1));
  }
  // The test DOM has its own declarations for the standard document methods.
  return document as typeof document & ParentNode;
};

/** Raw fragments stand alone. A served response keeps its document until the response is released. */
export const pageRoot = (scope: PageScope): ParentNode => {
  if (typeof scope === "string") return parse(scope);
  if ("querySelectorAll" in scope) return scope;
  const cached = documents.get(scope);
  if (cached) return cached;
  const root = parse(scope.html);
  // single-assignment-ignore: cache one document per response
  documents.set(scope, root);
  return root;
};
