// effects: pure
/**
 * The `<div class="prose"><h1>{heading}</h1>{children}</div>` opener many admin
 * pages start with — a top-level heading in a prose block, optionally followed
 * by intro copy or an actions row. Owning it here keeps that opener from being
 * re-authored (and re-detected as a clone) on every page that adopts it.
 */

import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import { divWithClass } from "#templates/components/div-with-class.tsx";

/** A `<div class="prose">` block — the standard prose styling wrapper the
 * components below share. */
export const Prose: (props: { children: Child }) => JSX.Element =
  divWithClass("prose");

/** A top-level `<h1>` page heading. Shared by the page {@link HeadingLayout}
 *  and the prose {@link ProseHeading} so the heading itself is authored once
 *  rather than re-written (and re-detected as a clone) in each wrapper. */
export const PageHeading = ({ heading }: { heading: Child }): JSX.Element => (
  <h1>{heading}</h1>
);

type HeadedContentProps = {
  heading: Child;
  children?: Child;
};

const headedBlock =
  (prose: boolean) =>
  ({ heading, children }: HeadedContentProps): JSX.Element => {
    const body = (
      <>
        <PageHeading heading={heading} />
        {children}
      </>
    );
    return prose ? <Prose>{body}</Prose> : body;
  };

export const HeadedContent = headedBlock(false);
export const ProseHeading = headedBlock(true);

/** Props carrying a single trusted HTML string. */
type HtmlProps = { html: string };

/** One paragraph of trusted HTML — `<p><Raw html=.../></p>`. Owned here so the
 *  same `<p>`-wrapped `<Raw>` is not re-authored (and re-detected as a clone)
 *  wherever a page drops a rich-text paragraph into a prose block. Keep this
 *  one `<Raw>` wrapper so the clone check sees one shape. */
export const RawParagraph = ({ html }: HtmlProps): JSX.Element => (
  <p>
    <Raw html={html} />
  </p>
);

/** A single prose paragraph rendered from a trusted HTML string — the
 * `<div class="prose"><p><Raw html=.../></p></div>` intro block several admin
 * pages open with. Owning it here keeps that shape from being re-authored (and
 * re-detected as a clone) per page. */
/* jscpd:ignore-start -- distinct two-tag JSX wrapper coincidence */
export const ProseIntro = ({ html }: HtmlProps): JSX.Element => (
  <Prose>
    <RawParagraph html={html} />
  </Prose>
);
/* jscpd:ignore-end */
