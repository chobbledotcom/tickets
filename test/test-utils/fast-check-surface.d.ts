/** Narrow `fast-check` surface used by property-based tests. */

export interface Arbitrary<T> {
  chain<U>(chainer: (value: T) => Arbitrary<U>): Arbitrary<U>;
  filter(predicate: (value: T) => boolean): Arbitrary<T>;
  map<U>(mapper: (value: T) => U): Arbitrary<U>;
}

export interface IProperty {
  readonly isAsync: () => false;
}

export interface IAsyncProperty {
  readonly isAsync: () => true;
}

export interface AssertParameters {
  numRuns?: number;
  seed?: number;
}

type ArbitraryTuple<Ts extends unknown[]> = {
  [K in keyof Ts]: Arbitrary<Ts[K]>;
};

type PropertyFactory<Result, Prop> = <Ts extends unknown[]>(
  ...args: [...ArbitraryTuple<Ts>, (...args: Ts) => Result]
) => Prop;

export function array<T>(
  arb: Arbitrary<T>,
  constraints?: { maxLength?: number; minLength?: number },
): Arbitrary<T[]>;

export function assert(
  property: IAsyncProperty,
  params?: AssertParameters,
): Promise<void>;
export function assert(property: IProperty, params?: AssertParameters): void;

export const asyncProperty: PropertyFactory<Promise<unknown>, IAsyncProperty>;

export function constant<T>(value: T): Arbitrary<T>;
export function constantFrom<const Ts extends readonly unknown[]>(
  ...values: Ts
): Arbitrary<Ts[number]>;

export function date(constraints?: { max?: Date; min?: Date }): Arbitrary<Date>;

export function integer(constraints?: {
  max?: number;
  min?: number;
}): Arbitrary<number>;

export function nat(constraints?: number | { max?: number }): Arbitrary<number>;

export function oneof<Ts extends unknown[]>(
  ...arbs: ArbitraryTuple<Ts>
): Arbitrary<Ts[number]>;

export const property: PropertyFactory<unknown, IProperty>;

export function record<T extends Record<string, unknown>>(
  model: {
    [K in keyof T]: Arbitrary<T[K]>;
  },
): Arbitrary<T>;

export function string(constraints?: {
  maxLength?: number;
  minLength?: number;
  unit?: string | Arbitrary<string>;
}): Arbitrary<string>;

export function stringMatching(regex: RegExp): Arbitrary<string>;

export function tuple<Ts extends unknown[]>(
  ...arbs: ArbitraryTuple<Ts>
): Arbitrary<Ts>;
