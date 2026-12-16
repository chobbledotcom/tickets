import { associateWith } from "@std/collections/associate-with";
import { omit } from "@std/collections/omit";
import { withCleanup } from "#scripts/cleanup.ts";

export interface WritableEnvironment {
  delete(key: string): void;
  get(key: string): string | undefined;
  set(key: string, value: string): void;
}

export type EnvironmentValues = Record<string, string | undefined>;

export type RunWithEnvironment = <Result>(
  values: EnvironmentValues | undefined,
  task: () => Promise<Result>,
) => Promise<Result>;

export const denoEnvironment: WritableEnvironment = Deno.env;

export const processEnvironment: WritableEnvironment = {
  delete: (key) => {
    // single-assignment-ignore: removes key from process environment
    delete process.env[key];
  },
  get: (key) => process.env[key],
  set: (key, value) => {
    // single-assignment-ignore: writes key to process environment
    process.env[key] = value;
  },
};

export const setEnvironmentValue = (
  environment: WritableEnvironment,
  key: string,
  value: string | undefined,
): void => {
  if (value === undefined) {
    // single-assignment-ignore: removes key from platform environment
    environment.delete(key);
  } else {
    // single-assignment-ignore: writes key to platform environment
    environment.set(key, value);
  }
};

export const applyEnvironment = (
  environment: WritableEnvironment,
  values: EnvironmentValues,
): void => {
  for (const [key, value] of Object.entries(values)) {
    setEnvironmentValue(environment, key, value);
  }
};

export const setDenoEnv = (key: string, value: string | undefined): void =>
  setEnvironmentValue(denoEnvironment, key, value);

export const applyDenoEnv = (values: EnvironmentValues): void =>
  applyEnvironment(denoEnvironment, values);

export const denoEnvWithout = (
  ...keys: readonly string[]
): Record<string, string> => omit(Deno.env.toObject(), keys);

export const environmentTasks =
  (environment: WritableEnvironment): RunWithEnvironment =>
  (values, task) => {
    if (!values) return task();
    const previous = associateWith(Object.keys(values), (key) =>
      environment.get(key),
    );
    return withCleanup(async () => {
      applyEnvironment(environment, values);
      return await task();
    }, [() => applyEnvironment(environment, previous)]);
  };
