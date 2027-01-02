// effects: pure
import { collectItemsWith } from "#shared/fp/cells.ts";

/** The shared success/error contract for operations that return one value. */
export type Result<T, E = string> =
  | { ok: true; value: T }
  | { ok: false; error: E };

/** A result, or the promise of one, as a validation step can answer. */
export type AsyncResult<T, E = string> = Result<T, E> | Promise<Result<T, E>>;

/** An operation that failed, with the message a person reads. */
export type Failure = { ok: false; error: string };

/** The success/error contract for an operation that returns no value: it
 * worked, or it failed with the message a person reads. */
export type Outcome = { ok: true } | Failure;

export const okResult = <T>(value: T): Result<T, never> => ({
  ok: true,
  value,
});

export const errorResult = <E = string>(error: E): { error: E; ok: false } => ({
  error,
  ok: false,
});

/** Refuse with one code of a closed set. The reader of the code writes the
 *  words, so a result never holds a sentence. `paramFault` is the shape for a
 *  refusal that names a parameter. */
export const refuse = <Code extends string>(
  code: Code,
): Result<never, Code> => ({
  error: code,
  ok: false,
});

/** Continue a successful result with `run`, or answer the same refusal. */
export const andThen = <Value, Output, Error>(
  result: Result<Value, Error>,
  run: (value: Value) => Output,
): Result<Output, Error> => (result.ok ? okResult(run(result.value)) : result);

type AsyncTask<T> = () => Promise<T>;

/** Run an async boundary call and return its value or thrown error as a Result. */
export const tryResultAsync = async <T>(
  action: AsyncTask<T>,
): Promise<Result<T, unknown>> => {
  try {
    return okResult(await action());
  } catch (error) {
    return errorResult(error);
  }
};

/** Run `work`, invoking `onError` when it throws before rethrowing. */
export const withErrorHandler = async <T>(
  work: () => T | Promise<T>,
  onError: (error: unknown) => unknown | Promise<unknown>,
): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    await onError(error);
    throw error;
  }
};

/** Run `run` on each item in order, stopping at the first failed result. */
export const eachResult = async <T, E = string>(
  items: readonly T[],
  run: (item: T) => Promise<{ ok: true } | { ok: false; error: E }>,
): Promise<Result<void, E>> => {
  for (const item of items) {
    const result = await run(item);
    if (!result.ok) return result;
  }
  return okResult(undefined);
};

/** Parse every item with one shared first-error traversal. The parser sees the
 * item's index, so a refusal can name its place. */
export const parseEach =
  <Input, Output, E = string>(
    parseItem: (item: Input, index: number) => Result<Output, E>,
  ) =>
  (items: readonly Input[]): Result<Output[], E> => {
    const { items: values, result: failed } = collectItemsWith<
      Output,
      { ok: false; error: E } | null
    >((emit) => {
      for (const [index, item] of items.entries()) {
        const parsed = parseItem(item, index);
        if (!parsed.ok) return parsed;
        emit(parsed.value);
      }
      return null;
    });
    return failed === null ? okResult(values) : failed;
  };

const objectErrorMessage = (error: object): string | null => {
  const values = error as Record<string, unknown>;
  const message = values.message ?? values.code;
  return typeof message === "string" && message ? message : null;
};

const errorMessage = (error: unknown): string | null => {
  if (typeof error === "string") return error || null;
  if (error instanceof Error) return error.message || error.name;
  if (Array.isArray(error)) {
    const messages = error.map(errorMessage);
    return messages.length > 0 && messages.every((message) => message !== null)
      ? messages.join(", ")
      : null;
  }
  return error && typeof error === "object" ? objectErrorMessage(error) : null;
};

/** Return a successful value, or throw the failed result's useful message. */
export const requireSuccess = <T, E>(
  result: Result<T, E>,
  context?: string,
): T => {
  if (result.ok) return result.value;
  const message = errorMessage(result.error);
  if (message === null) throw new Error("Failed result is missing an error");
  throw new Error(context ? `${context}: ${message}` : message);
};
