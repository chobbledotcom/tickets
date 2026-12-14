/** Narrow `@cucumber/cucumber` surface used by spec steps and hooks. */

import type { Buffer } from "node:buffer";
import type { GherkinDocument, Pickle } from "@cucumber/messages";

export interface World {
  attach(
    data: Buffer | string,
    options?: string | { fileName?: string; mediaType: string },
  ): void | Promise<void>;
}

export interface DataTable {
  hashes(): Record<string, string>[];
  raw(): string[][];
  rows(): string[][];
  rowsHash(): Record<string, string>;
}

export interface ITestCaseHookParameter {
  gherkinDocument: GherkinDocument;
  pickle: Pickle;
  result?: { status: string };
}

interface IDefineTestCaseHookOptions {
  tags?: string;
  timeout?: number;
}

interface StepDefinitionOptions {
  timeout?: number;
}

type HookCode<TWorld = unknown> = (
  this: TWorld,
  arg: ITestCaseHookParameter,
) => unknown;

type StepCode<TWorld = unknown, Args extends unknown[] = never[]> = (
  this: TWorld,
  ...args: Args
) => unknown;

interface HookDefiner {
  <TWorld = unknown>(code: HookCode<TWorld>): void;
  <TWorld = unknown>(
    options: IDefineTestCaseHookOptions,
    code: HookCode<TWorld>,
  ): void;
}

interface StepDefiner {
  <TWorld = unknown, Args extends unknown[] = never[]>(
    pattern: string | RegExp,
    code: StepCode<TWorld, Args>,
  ): void;
  <TWorld = unknown, Args extends unknown[] = never[]>(
    pattern: string | RegExp,
    options: StepDefinitionOptions,
    code: StepCode<TWorld, Args>,
  ): void;
}

export declare const After: HookDefiner;
export declare const Before: HookDefiner;
export declare const Given: StepDefiner;
export declare const Then: StepDefiner;
export declare const When: StepDefiner;
