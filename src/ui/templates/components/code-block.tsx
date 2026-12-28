// effects: pure
/**
 * Reusable `<pre><code>` blocks for guide examples and API key documentation.
 */

import type { Child } from "#jsx/jsx-runtime.ts";
import { LabelledBlock } from "#templates/components/labelled-block.tsx";

/** A `<pre><code>…</code></pre>` block shared by guide examples. */
export const CodeBlock = ({ code }: { code: string }): JSX.Element => (
  <pre>
    <code>{code}</code>
  </pre>
);

/** A labelled block of example code, bold callout then `<pre>`. */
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
