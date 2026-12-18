/** Narrow `@cucumber/cucumber/api` surface used by the spec runner and tests. */

import type { Envelope } from "@cucumber/messages";

export interface IRunConfiguration {
  readonly runtime?: unknown;
  readonly sources?: unknown;
  readonly support?: unknown;
}

interface IRunEnvironment {
  cwd?: string;
}

interface ILoadConfigurationOptions {
  file?: false | string;
  provided?: {
    failFast?: boolean;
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

interface ILoadSupportOptions {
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

export declare function loadConfiguration(
  options?: ILoadConfigurationOptions,
  environment?: IRunEnvironment,
): Promise<{ runConfiguration: IRunConfiguration }>;

export declare function loadSupport(
  options: ILoadSupportOptions,
  environment?: IRunEnvironment,
): Promise<object>;

export declare function runCucumber(
  configuration: IRunConfiguration,
  environment?: IRunEnvironment,
  onMessage?: (message: Envelope) => void,
): Promise<{ success: boolean }>;
