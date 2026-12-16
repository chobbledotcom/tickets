// effects: pure
/**
 * Weakly-keyed metadata tables and flags for immutable domain objects.
 *
 * Encapsulates the single WeakMap/WeakSet write when an internal factory
 * tags a freshly constructed object (SQL statements, column descriptors,
 * query expressions) without mutating the object itself.
 */

/** Attach and read private metadata on object instances via a WeakMap. */
export const objectMetadata = <K extends object, V>(): {
  attach: <T extends K>(target: T, value: V) => T;
  read: (target: K) => V | undefined;
} => {
  const table = new WeakMap<K, V>();
  return {
    attach: (target, value) => {
      // single-assignment-ignore: attaches immutable metadata to fresh object
      table.set(target, value);
      return target;
    },
    read: (target) => table.get(target),
  };
};

/** Mark and test object instances with a private WeakSet flag. */
export const objectFlag = <K extends object>(): {
  has: (target: K) => boolean;
  mark: <T extends K>(target: T) => T;
} => {
  const marked = new WeakSet<K>();
  return {
    has: (target) => marked.has(target),
    mark: (target) => {
      // single-assignment-ignore: marks fresh object in private WeakSet
      marked.add(target);
      return target;
    },
  };
};
