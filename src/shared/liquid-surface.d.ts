/** Narrow `liquidjs` surface used by template rendering and validation. */

/** @unread-fields provider-input: ts-types binds LiquidOptions in liquid-engine.ts. */
interface LiquidOptions {
  outputEscape?: "escape";
  strictFilters?: boolean;
  strictVariables?: boolean;
}

/** @unread-fields provider-input: Deno @ts-types binds Liquid in liquid-engine.ts. */
export declare class Liquid {
  constructor(options?: LiquidOptions);
  filters: Record<string, unknown>;
  parse(html: string): unknown[];
  parseAndRender(html: string, scope?: object): Promise<string>;
  parseAndRenderSync(html: string, scope?: object): string;
  registerFilter<Args extends unknown[]>(
    name: string,
    impl: (...args: Args) => unknown,
  ): void;
}
