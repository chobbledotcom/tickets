import { mapSequential, uniqueBy } from "#fp";
import { walkGraphAsync } from "#scripts/fp.ts";
import type { GuideSources } from "#scripts/model-guides/render.ts";
import {
  readSourceDefinition,
  type SourceDefinition,
} from "#scripts/model-guides/source.ts";
import {
  definitionIndex,
  readTlaModule,
  type TlaModule,
} from "#scripts/model-guides/tla.ts";
import type { CodeAnchor, ModelGuide } from "#scripts/model-guides/types.ts";
import {
  issue,
  type ModuleRun,
  sourceKey,
} from "#scripts/model-guides/validate.ts";
import { rethrowUnlessNotFound } from "#scripts/not-found.ts";
import type { VerificationModule } from "#scripts/verify-models/spec.ts";
import { errorMessage } from "#shared/error-message.ts";

/** The file reads that the guide check needs. */
export type GuideAccess = {
  readonly read: (path: string) => Promise<string>;
};

export const denoGuideAccess: GuideAccess = {
  read: (path) => Deno.readTextFile(path),
};

const readOptionalHelper = async (
  name: string,
  read: (path: string) => Promise<string>,
): Promise<TlaModule | null> => {
  const path = `verification/${name}.tla`;
  try {
    return readTlaModule(path, await read(path));
  } catch (error) {
    rethrowUnlessNotFound(error);
    return null;
  }
};

export const loadTlaModule = async (
  declaration: VerificationModule,
  read: (path: string) => Promise<string>,
): Promise<ModuleRun> => {
  const modelPath = `verification/${declaration.module}.tla`;
  const model = readTlaModule(modelPath, await read(modelPath));
  const helpers = await walkGraphAsync<string, TlaModule>(
    model.extends,
    async (name) => {
      const helper = await readOptionalHelper(name, read);
      return helper === null
        ? { next: [] }
        : { item: helper, next: helper.extends };
    },
  );
  return { declaration, index: definitionIndex(model, helpers), module: model };
};

type LoadedSource =
  | {
      readonly kind: "ok";
      readonly key: string;
      readonly definition: SourceDefinition;
    }
  | { readonly kind: "issue"; readonly message: string };

const loadOneSource = async (
  module: string,
  anchor: CodeAnchor,
  access: GuideAccess,
): Promise<LoadedSource> => {
  try {
    const content = await access.read(anchor.path);
    return {
      definition: readSourceDefinition(
        anchor.path,
        content,
        anchor.symbol,
        anchor.detail ?? "signature",
      ),
      key: sourceKey(anchor),
      kind: "ok",
    };
  } catch (error) {
    const detail = errorMessage(error);
    return {
      kind: "issue",
      message: issue(
        `guide ${module}`,
        "guide-source",
        `The guide names a declaration that cannot be read: ${anchor.path}#${anchor.symbol}. ${detail}`,
        "Read the declaration, or remove it from the step.",
      ),
    };
  }
};

export const loadSources = async (
  guide: ModelGuide,
  access: GuideAccess,
): Promise<{
  readonly definitions: ReadonlyMap<string, SourceDefinition>;
  readonly findings: string[];
}> => {
  const anchors = uniqueBy(sourceKey)(guide.steps.flatMap((step) => step.code));
  const results = await mapSequential((anchor: CodeAnchor) =>
    loadOneSource(guide.module, anchor, access),
  )(anchors);
  return {
    definitions: new Map(
      results.flatMap((entry) =>
        entry.kind === "ok" ? [[entry.key, entry.definition] as const] : [],
      ),
    ),
    findings: results.flatMap((entry) =>
      entry.kind === "issue" ? [entry.message] : [],
    ),
  };
};

export const sourcesFor = (
  run: ModuleRun,
  definitions: ReadonlyMap<string, SourceDefinition>,
): GuideSources => ({
  definition: (name) => run.index.get(name),
  model: run.module,
  source: (anchor) => definitions.get(sourceKey(anchor))!,
});
