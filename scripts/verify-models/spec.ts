import type {
  ModelDataSource,
  TlaRecord,
} from "#scripts/verify-models/data.ts";

export const TRANSLATOR = "Translator";

type Witness = {
  initial: readonly [TlaRecord];
  step: readonly [TlaRecord, TlaRecord];
};

export type CheckPhase = keyof Witness;

export const CHECK_PHASES: Record<
  CheckPhase,
  { init: string; length: number; name: string }
> = {
  initial: { init: "Init", length: 0, name: "initial state" },
  step: { init: "Safety", length: 1, name: "unrestricted safety step" },
};

type Witnesses<Phase extends CheckPhase> = readonly [
  Witness[Phase],
  ...Witness[Phase][],
];

export type ControlEvidence = {
  [Phase in CheckPhase]: {
    readonly name: string;
    readonly phase: Phase;
    readonly witnesses: Witnesses<Phase>;
  };
}[CheckPhase];

export type ModelControl = ControlEvidence & {
  readonly data: ModelDataSource;
};

type EvidenceInput = {
  readonly name: string;
  readonly phase: CheckPhase;
  readonly witnesses: readonly (readonly TlaRecord[])[];
};

/** Every alternative must identify the fault in every state of its trace. */
export const hasValidWitnesses = (
  input: EvidenceInput,
): input is ControlEvidence =>
  input.witnesses.length > 0 &&
  input.witnesses.every(
    (states) =>
      states.length === CHECK_PHASES[input.phase].length + 1 &&
      states.every((state) => Object.keys(state).length > 0),
  );

export const controlEvidence = (input: EvidenceInput): ControlEvidence => {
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
    witnesses: Witnesses<Phase>,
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
