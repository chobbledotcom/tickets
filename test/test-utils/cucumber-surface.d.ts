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

export interface IDefineTestCaseHookOptions {
  tags?: string;
  timeout?: number;
}

export interface StepDefinitionOptions {
  timeout?: number;
}

export type HookCode<TWorld = unknown> = (
  this: TWorld,
  arg: ITestCaseHookParameter,
) => unknown;

export type StepCode<TWorld = unknown, Args extends unknown[] = never[]> = (
  this: TWorld,
  ...args: Args
) => unknown;

export interface HookDefiner {
  <TWorld = unknown>(code: HookCode<TWorld>): void;
  <TWorld = unknown>(
    options: IDefineTestCaseHookOptions,
    code: HookCode<TWorld>,
  ): void;
}

export interface StepDefiner {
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

export const After: HookDefiner;
export const Before: HookDefiner;
export const Given: StepDefiner;
export const Then: StepDefiner;
export const When: StepDefiner;
