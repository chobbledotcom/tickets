/** Narrow `@formatjs/icu-messageformat-parser` surface used by rebrand.ts. */

/** @unread-fields provider-input: ts-types binds LiteralElement in rebrand.ts. */
interface LiteralElement {
  value: string;
}

/** @unread-fields provider-input: ts-types binds BranchElement in rebrand.ts. */
interface BranchElement {
  options: Record<string, { value: MessageFormatElement[] }>;
}

/** @unread-fields provider-input: ts-types binds MessageFormatElement in rebrand.ts. */
export type MessageFormatElement =
  | LiteralElement
  | BranchElement
  | { readonly type: number };

export declare function isLiteralElement(
  el: MessageFormatElement,
): el is LiteralElement;

export declare function isPluralElement(
  el: MessageFormatElement,
): el is BranchElement;

export declare function isSelectElement(
  el: MessageFormatElement,
): el is BranchElement;

export declare function parse(
  message: string,
  options?: { ignoreTag?: boolean },
): MessageFormatElement[];
