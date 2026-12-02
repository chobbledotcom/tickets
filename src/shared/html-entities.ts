// effects: pure
/** The HTML entities the app writes, decoded to their characters. The
 *  ampersand goes last, or an escaped entity decodes twice. */

import { replacing } from "#shared/replacements.ts";

export const decodeHtmlEntities = replacing(
  [/&lt;/g, "<"],
  [/&gt;/g, ">"],
  [/&quot;/g, '"'],
  [/&#39;|&#x27;|&apos;/g, "'"],
  [/&nbsp;/g, " "],
  [/&amp;/g, "&"],
);
