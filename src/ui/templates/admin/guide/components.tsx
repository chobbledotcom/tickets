// effects: pure
/**
 * Shared building blocks for the admin guide.
 *
 * Section/Q render the FAQ accordion structure. Faq is the data-driven form
 * that pulls its question and answer HTML from the guide.q.* and guide.a.*
 * locale keys.
 */

import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import {
  ADMIN_SURFACE,
  type AdminDestinationId,
  adminDestinationAllowed,
  adminPattern,
} from "#shared/admin-surface.ts";
import { ownNameOf } from "#shared/fp-records.ts";
import {
  type GuideSectionId,
  sectionHeading,
} from "#templates/admin/guide/anchors.ts";
import { sectionsRenderer } from "#templates/components/aggregate-sections.tsx";
import { LabelledBlock } from "#templates/components/labelled-block.tsx";
import { PageBlock } from "#templates/components/page-structure.tsx";
import type { TitledBlock } from "#templates/components/titled-block.ts";

/** Host-level configuration info passed from the route */
export type GuideHostConfig = {
  hostEmailProvider: string | null;
  hostEmailFromAddress: string | null;
  hostAppleWalletPassTypeId: string | null;
  hostGoogleWalletIssuerId: string | null;
  builderEnabled: boolean;
};

export const Section = ({
  id,
  title,
  children,
}: { id?: string | undefined } & TitledBlock): JSX.Element => (
  <PageBlock>
    <h3 id={id}>{title}</h3>
    {children}
  </PageBlock>
);

export const Q = ({
  q,
  children,
}: {
  q: string;
  children?: Child;
}): JSX.Element => (
  <details>
    <summary>{q}</summary>
    {children}
  </details>
);

/** A `<pre><code>…</code></pre>` block shared by guide examples. */
export const CodeBlock = ({ code }: { code: string }): JSX.Element => (
  <pre>
    <code>{code}</code>
  </pre>
);

/** A labelled block of example code, bold callout then `<pre>`: the shape
 * every guide example shows. Owning it here keeps the pair of lines from
 * being re-authored (and re-detected as clones) per example. */
export const ExampleCode = ({
  label,
  code,
}: {
  label: Child;
  code: string;
}): JSX.Element => (
  <LabelledBlock label={label}>
    <CodeBlock code={code} />
  </LabelledBlock>
);

/** Data-driven FAQ entry: question and answer HTML come from guide.q.* / guide.a.* keys.
 * The details element carries the entry's id as an anchor, so admin pages can
 * link straight to one answer. */
export const Faq = ({
  id,
  params,
}: {
  id: string;
  params?: Record<string, unknown>;
}): JSX.Element => (
  <details id={id}>
    <summary>{t(`guide.q.${id}`, params)}</summary>
    <Raw html={t(`guide.a.${id}`, params)} />
  </details>
);

/**
 * The guide as data: a flat, ordered list of {@link GuideSection}s, each owning
 * a flat list of {@link GuideEntry}s. An entry can never itself be a section.
 * That removes a class of layout bug where a sub-section authored mid-list
 * renders its heading there and pulls every later entry under it.
 *
 * All copy lives in the locale. A section's heading comes from
 * `guide.sections.<titleKey>`, and an entry's question from `guide.q.<id>`.
 * A plain string or `faqWith(id, params)` renders its answer from `guide.a.<id>`,
 * and `custom(id, body)` supplies a bespoke body for structured or host-dependent
 * content.
 */

/** A data-driven FAQ entry whose answer HTML takes ICU parameters. */
export type GuideFaqWith = { id: string; params: Record<string, unknown> };

/** A hand-authored entry: a `guide.q.<custom>` question with a bespoke answer
 * body. Use it where the answer depends on host configuration, or contains
 * rich/structured HTML that cannot be a static locale string. */
export type GuideCustom = { custom: string; body: JSX.Element };

/** One entry beneath a section heading — a plain locale-key FAQ id string, a
 * parameterized FAQ entry, or a custom entry, never a section itself. */
export type GuideEntry = string | GuideFaqWith | GuideCustom;

/** A guide section: one <h3> heading (from guide.sections.<titleKey>) and the
 * flat list of entries under it. A section with an anchor takes its anchor
 * and heading from `sectionHeading`, so pages can link to it by a checked id. */
export type GuideSection = {
  id?: GuideSectionId;
  titleKey: string;
  entries: GuideEntry[];
};

/** A JSON example `<pre>` block followed by the shared "prices are in the
 * smallest currency unit" note. */
export const PricedJsonExample = ({
  children,
  json,
}: {
  children?: Child;
  json: string;
}): JSX.Element => (
  <>
    <CodeBlock code={json} />
    <p>
      {t("guide.priced_json_note")} {children}
    </p>
  </>
);

/** Author a custom entry: a localized question plus a bespoke answer body. */
export const custom = (id: string, body: JSX.Element): GuideCustom => ({
  body,
  custom: id,
});

/** Author a data-driven FAQ whose answer HTML takes ICU parameters. */
export const faqWith = (
  id: string,
  params: Record<string, unknown>,
): GuideFaqWith => ({ id, params });

/** Author a section whose every entry is a data-driven FAQ: its anchor id and
 * its entry ids. */
export const faqSection = (
  id: GuideSectionId,
  ids: readonly string[],
): GuideSection => ({
  entries: [...ids],
  ...sectionHeading(id),
});

const renderEntry = (entry: GuideEntry): JSX.Element => {
  if (typeof entry === "string") return <Faq id={entry} />;
  if ("id" in entry) return <Faq id={entry.id} params={entry.params} />;
  return <Q q={t(`guide.q.${entry.custom}`)}>{entry.body}</Q>;
};

const sectionBlocks = sectionsRenderer((section: GuideSection) => (
  <Section id={section.id} title={t(`guide.sections.${section.titleKey}`)}>
    {section.entries.map(renderEntry)}
  </Section>
));

const isDestination = ownNameOf<AdminDestinationId>(ADMIN_SURFACE.destinations);
const GUIDE_TOKEN_PATTERN = /\[\[([^\]]+)\]\]/g;
const GUIDE_LINK_PATTERN = /^(\w+)((?:#[\w-]+)?)\|([^<>]+)$/;

/** The catalogue marks admin links as [[destination#anchor|label]].
 * Keep the label alone in a guide excerpt without a viewer. */
export const renderGuideSections = (
  sections: readonly GuideSection[],
  viewer?: AdminSurfaceContext,
): JSX.Element => {
  const html = String(sectionBlocks(sections)).replaceAll(
    GUIDE_TOKEN_PATTERN,
    (_, token: string) => {
      const match = GUIDE_LINK_PATTERN.exec(token);
      if (match === null) {
        throw new Error(`Invalid guide link token: [[${token}]]`);
      }
      const [id, anchor, label] = [
        match[1] as string,
        match[2] as string,
        match[3] as string,
      ];
      if (!isDestination(id)) {
        throw new Error(`Unknown guide destination: ${id}`);
      }
      if (!viewer || !adminDestinationAllowed(id, viewer)) return label;
      return String(
        <a href={`${adminPattern(id)}${anchor}`}>
          <Raw html={label} />
        </a>,
      );
    },
  );
  return <Raw html={html} />;
};
