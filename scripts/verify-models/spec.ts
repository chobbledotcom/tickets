import * as v from "valibot";
import {
  type ModelDataSource,
  type TlaRecord,
  tlaScalar,
} from "#scripts/verify-models/data.ts";

export const TRANSLATOR = "Translator";

/** Check every own field, even keys that a record parser can discard. */
const state = v.custom<TlaRecord>((value) => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const fields = Object.values(value);
  return fields.length > 0 && fields.every((atom) => v.is(tlaScalar, atom));
});

const witnessesFor = <Schema extends v.GenericSchema>(trace: Schema) =>
  v.pipe(v.tupleWithRest([trace], trace), v.readonly());

const controlSchema = v.pipe(
  v.variant("phase", [
    v.object({
      name: v.string(),
      phase: v.literal("initial"),
      witnesses: witnessesFor(v.pipe(v.strictTuple([state]), v.readonly())),
    }),
    v.object({
      name: v.string(),
      phase: v.literal("step"),
      witnesses: witnessesFor(
        v.pipe(v.strictTuple([state, state]), v.readonly()),
      ),
    }),
  ]),
  v.readonly(),
);

export type ControlEvidence = v.InferOutput<typeof controlSchema>;
export type CheckPhase = ControlEvidence["phase"];

export const CHECK_PHASES: Record<
  CheckPhase,
  { init: string; length: number; name: string }
> = {
  initial: { init: "Init", length: 0, name: "initial state" },
  step: { init: "Safety", length: 1, name: "unrestricted safety step" },
};

export type ModelControl = ControlEvidence & {
  readonly data: ModelDataSource;
};

/** Every alternative must identify the fault in every state of its trace. */
export const hasValidWitnesses = (input: unknown): input is ControlEvidence =>
  v.is(controlSchema, input);

export const controlEvidence = (
  input: Pick<ControlEvidence, "name" | "phase" | "witnesses">,
): ControlEvidence => {
  if (!hasValidWitnesses(input)) {
    throw new Error(`Invalid ${input.phase} witness for ${input.name}.`);
  }
  return input;
};

type ModuleContext = {
  readonly module: string;
  readonly context: readonly string[];
};

export type VerificationModule = ModuleContext &
  (
    | { readonly kind: "helper" }
    | {
        readonly kind: "model";
        readonly data: ModelDataSource;
        readonly controls: readonly [ModelControl, ...ModelControl[]];
      }
  );

/** Load a producer only when the checker requests its data. */
const dataFrom =
  <Module>(load: () => Promise<Module>) =>
  (select: (module: Module) => ModelDataSource): ModelDataSource =>
  async () =>
    select(await load())();

/** A control names the producer export that supplies its facts. */
type ControlDefinition<Name extends string> = {
  [Phase in CheckPhase]: readonly [
    name: string,
    phase: Phase,
    data: Name,
    witnesses: Extract<ControlEvidence, { phase: Phase }>["witnesses"],
  ];
}[CheckPhase];

type ModelDeclaration<ControlName extends string> = {
  readonly context: readonly string[];
  readonly controls: readonly [
    ControlDefinition<ControlName>,
    ...ControlDefinition<ControlName>[],
  ];
  readonly module: string;
};

/** Declare a model whose facts come from the exports of one lazy producer. The
 * declaration names each export. Nothing loads until the checker asks. */
export const modelFrom = <
  const Name extends string,
  Producer extends Record<Name, ModelDataSource>,
>(
  load: () => Promise<Producer>,
  declaration: ModelDeclaration<Name> & { readonly data: Name },
): Extract<VerificationModule, { readonly kind: "model" }> => {
  const lazy = dataFrom(load);
  const control = ([
    name,
    phase,
    data,
    witnesses,
  ]: ControlDefinition<Name>): ModelControl => ({
    ...controlEvidence({ name, phase, witnesses }),
    data: lazy((producer) => producer[data]),
  });
  const [first, ...rest] = declaration.controls;
  return {
    context: declaration.context,
    controls: [control(first), ...rest.map(control)],
    data: lazy((producer) => producer[declaration.data]),
    kind: "model",
    module: declaration.module,
  };
};

/** Review context is source code under the declared repository roots. */
export const isReviewSourcePath = (path: string): boolean =>
  /^(?:src|scripts|verification)\/.+\.(?:[cm]?tsx?|tla)$/.test(path) &&
  !path.includes("\\") &&
  path.split("/").every((part) => part !== "" && !part.startsWith("."));
