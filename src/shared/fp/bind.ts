// effects: pure
/** Give `fn` its first argument later: `bindFirst(fn)(a)(...rest)` calls
 * `fn(a, ...rest)`. Lets a plain multi-argument function keep currying's
 * partial application without writing a returned closure at the call site. */
export const bindFirst =
  <A, Rest extends unknown[], R>(
    fn: (first: A, ...rest: Rest) => R,
  ): ((first: A) => (...rest: Rest) => R) =>
  (first) =>
  (...rest) =>
    fn(first, ...rest);

/** A function that always returns the same value, whatever it is called with. */
export const constant =
  <T>(value: T) =>
  (_unused: unknown): T =>
    value;

/** Read one item's flag from a table keyed by its kind. The table is a full
 *  `Record`, so a forgotten kind fails to compile. */
export const flagOfKind =
  <Kind extends string>(flags: Record<Kind, boolean>) =>
  (item: { readonly kind: Kind }): boolean =>
    flags[item.kind];

/** One answer for each kind of a union, typed for the member of that kind. A
 *  new kind fails to compile until every table answers it. */
export type KindAnswers<
  Item extends { readonly kind: string },
  Answer,
  Context = undefined,
> = {
  readonly [Kind in Item["kind"]]: (
    item: Extract<Item, { kind: Kind }>,
    context: Context,
  ) => Answer;
};

/** Call the entry of a `KindAnswers` table that matches `kind`. Passing
 *  `item.kind` from the caller keeps the concrete union's `kind` read visible. */
export const dispatchKind = <
  Item extends { readonly kind: string },
  Kind extends Item["kind"],
  Answer,
  Context = undefined,
>(
  table: KindAnswers<Item, Answer, Context>,
  kind: Kind,
  item: Extract<Item, { kind: Kind }>,
  ...args: [Context] extends [undefined] ? [] : [context: Context]
): Answer => table[kind](item as never, args[0] as Context);
