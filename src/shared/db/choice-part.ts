import {
  combinePageParts,
  knownPart,
  type PagePart,
} from "#db/fill-together.ts";
import { identity } from "#fp";

/** On a refused save the form supplies the selection, not the database. */
export const choicePart = <Item, Key = number>({
  options,
  selected,
}: {
  options: PagePart<Item[]>;
  selected: PagePart<Key[]> | Key[];
}) =>
  combinePageParts(
    {
      options,
      selected: Array.isArray(selected) ? knownPart(selected) : selected,
    },
    identity<{ options: Item[]; selected: Key[] }>,
  );
