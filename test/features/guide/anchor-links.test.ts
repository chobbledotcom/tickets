import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  type GuideEntry,
  type GuideSection,
  renderGuideSections,
} from "#features/guide/components.tsx";
import { guideSections } from "#features/guide/templates.tsx";
import { withAdminSurface } from "#shared/admin-surface/context.ts";
import { testAdminSurface } from "#test-utils/admin-page-test.ts";
import { walkSourceFiles } from "#test-utils/walk-src.ts";

/**
 * Every `/admin/guide#<anchor>` deep-link in the source must point at a real
 * guide section id, or at a real data-driven faq entry id (the entry renders
 * its id as an anchor on its details element). A page footer or inline link
 * to an anchor that doesn't exist scrolls to nothing, so this catches broken
 * anchors at authoring time instead of shipping a dead link — the same way
 * `guide-schema.test.ts` keeps the section ids unique.
 *
 * PENDING_SECTIONS are anchors whose guide section is planned but not yet
 * written. Their links are allowed to dangle until the section lands; delete
 * an entry here as soon as its section is authored (the second test fails if
 * you forget).
 */
const PENDING_SECTIONS = new Set<string>([]);

const SRC_DIR = "src";
const ANCHOR = /\/admin\/guide#([a-z0-9_-]+)/g;

/** Every section id the guide renders (Built Sites included via `builder`),
 * matching the fixture `guide-schema.test.ts` uses. */
const sections = (): GuideSection[] =>
  withAdminSurface(testAdminSurface("owner", { builder: true }), () =>
    guideSections({
      hostAppleWalletPassTypeId: null,
      hostEmailFromAddress: null,
      hostEmailProvider: null,
      hostGoogleWalletIssuerId: null,
    }),
  );

const sectionIds = (): Set<string> =>
  new Set(
    sections()
      .map((section: GuideSection) => section.id)
      .filter((id) => id !== undefined),
  );

/** Every data-driven faq entry id the guide renders, each one an anchor on
 * its own details element. */
const entryIds = (): Set<string> =>
  new Set(
    sections()
      .flatMap((section: GuideSection) => section.entries)
      .map((entry: GuideEntry) =>
        typeof entry === "string" ? entry : undefined,
      )
      .filter((id) => id !== undefined),
  );

describe("guide anchor links", () => {
  it("every /admin/guide#anchor resolves to a real section or faq entry", () => {
    const ids = new Set([...sectionIds(), ...entryIds()]);
    const broken: string[] = [];
    for (const file of walkSourceFiles(SRC_DIR, [".ts", ".tsx", ".json"])) {
      const src = Deno.readTextFileSync(file);
      for (const m of src.matchAll(ANCHOR)) {
        const anchor = m[1]!;
        if (!ids.has(anchor) && !PENDING_SECTIONS.has(anchor)) {
          broken.push(`${file}: #${anchor}`);
        }
      }
    }
    expect(broken).toEqual([]);
  });

  it("PENDING_SECTIONS has no stale entry (its section now exists)", () => {
    const ids = sectionIds();
    const stale = [...PENDING_SECTIONS].filter((anchor) => ids.has(anchor));
    expect(stale).toEqual([]);
  });

  it("every in-page #anchor inside the guide resolves", () => {
    const ids = new Set([...sectionIds(), ...entryIds()]);
    const html = String(renderGuideSections(sections()));
    const broken = [...html.matchAll(/href="#([a-z0-9_-]+)"/g)]
      .map((match) => match[1]!)
      .filter((anchor) => !ids.has(anchor));
    expect(broken).toEqual([]);
  });
});
