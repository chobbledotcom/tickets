// effects: pure
/** A base class for named `Error` subclasses.
 *
 * Returns an anonymous `Error` subclass whose instances carry `name`, so a
 * concrete error is just `class MyError extends namedError("MyError") {}` — no
 * repeated `constructor(message) { super(message); this.name = … }` boilerplate.
 * The concrete subclass stays a real named class, so it works as both a value
 * (`new`, `instanceof`) and a type.
 */
export const namedError = (
  name: string,
): (new (
  message?: string,
  options?: ErrorOptions,
) => Error) =>
  class extends Error {
    override readonly name = name;
  };

/** A named `Error` subclass that formats one argument into its message. */
export const formattedError = <Arg>(
  name: string,
  format: (arg: Arg) => string,
): (new (
  arg: Arg,
) => Error) =>
  class extends namedError(name) {
    constructor(arg: Arg) {
      super(format(arg));
    }
  };

/** True when a fetch was aborted, including an abort caused by its timeout. */
export const isAbortOrTimeoutError = (error: unknown): boolean =>
  error instanceof DOMException &&
  (error.name === "AbortError" || error.name === "TimeoutError");
