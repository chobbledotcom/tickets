/** Narrow `@cucumber/cucumber/api` surface used by the spec runner and tests. */

import type { Envelope } from "@cucumber/messages";

export interface IRunConfiguration {
  readonly runtime?: unknown;
  readonly sources?: unknown;
  readonly support?: unknown;
}

export interface IRunEnvironment {
  cwd?: string;
}

export interface ILoadConfigurationOptions {
  file?: false | string;
  provided?: {
    format?: string[];
    import?: string[];
    order?: string;
    parallel?: number;
    paths?: string[];
    publish?: boolean;
    retry?: number;
    strict?: boolean;
    tags?: string;
  };
}

export interface ILoadSupportOptions {
  sources: {
    defaultDialect: string;
    names: string[];
    order: string;
    paths: string[];
    tagExpression: string;
  };
  support: {
    importPaths: string[];
  };
}

export function loadConfiguration(
  options?: ILoadConfigurationOptions,
  environment?: IRunEnvironment,
): Promise<{ runConfiguration: IRunConfiguration }>;

export function loadSupport(
  options: ILoadSupportOptions,
  environment?: IRunEnvironment,
): Promise<object>;

export function runCucumber(
  configuration: IRunConfiguration,
  environment?: IRunEnvironment,
  onMessage?: (message: Envelope) => void,
): Promise<{ success: boolean }>;
