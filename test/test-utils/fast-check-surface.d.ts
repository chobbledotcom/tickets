/** Narrow `fast-check` surface used by property-based tests. */

export interface Arbitrary<T> {
  chain<U>(chainer: (value: T) => Arbitrary<U>): Arbitrary<U>;
  filter(predicate: (value: T) => boolean): Arbitrary<T>;
  map<U>(mapper: (value: T) => U): Arbitrary<U>;
}

interface IProperty {
  readonly isAsync: () => false;
}

interface IAsyncProperty {
  readonly isAsync: () => true;
}

interface AssertParameters {
  numRuns?: number;
  seed?: number;
}

type ArbitraryTuple<Ts extends unknown[]> = {
  [K in keyof Ts]: Arbitrary<Ts[K]>;
};

type PropertyFactory<Result, Prop> = <Ts extends unknown[]>(
  ...args: [...ArbitraryTuple<Ts>, (...args: Ts) => Result]
) => Prop;

export declare function array<T>(
  arb: Arbitrary<T>,
  constraints?: { maxLength?: number; minLength?: number },
): Arbitrary<T[]>;

export declare function assert(
  property: IAsyncProperty,
  params?: AssertParameters,
): Promise<void>;
export declare function assert(
  property: IProperty,
  params?: AssertParameters,
): void;

export declare const asyncProperty: PropertyFactory<
  Promise<unknown>,
  IAsyncProperty
>;

export declare function constant<T>(value: T): Arbitrary<T>;
export declare function constantFrom<const Ts extends readonly unknown[]>(
  ...values: Ts
): Arbitrary<Ts[number]>;

export declare function date(constraints?: {
  max?: Date;
  min?: Date;
}): Arbitrary<Date>;

export declare function integer(constraints?: {
  max?: number;
  min?: number;
}): Arbitrary<number>;

export declare function nat(
  constraints?: number | { max?: number },
): Arbitrary<number>;

export declare function oneof<Ts extends unknown[]>(
  ...arbs: ArbitraryTuple<Ts>
): Arbitrary<Ts[number]>;

export declare const property: PropertyFactory<unknown, IProperty>;

export declare function record<T extends Record<string, unknown>>(
  model: {
    [K in keyof T]: Arbitrary<T[K]>;
  },
): Arbitrary<T>;

export declare function string(constraints?: {
  maxLength?: number;
  minLength?: number;
  unit?: string | Arbitrary<string>;
}): Arbitrary<string>;

export declare function stringMatching(regex: RegExp): Arbitrary<string>;

export declare function tuple<Ts extends unknown[]>(
  ...arbs: ArbitraryTuple<Ts>
): Arbitrary<Ts>;
