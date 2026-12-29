import { once } from "#fp";
import type { ModelDataSource } from "#scripts/verify-models/compiler/data.ts";
import {
  faultPlan,
  type ModelText,
  readModel,
} from "#scripts/verify-models/compiler/language.ts";
import { notificationFlagLeaseDeclaration } from "#scripts/verify-models/models/notification-flag-lease/declaration.ts";
import { bindNotificationFlagLease } from "#scripts/verify-models/models/notification-flag-lease/language.ts";
import { sealedOrderDeclaration } from "#scripts/verify-models/models/sealed-order/declaration.ts";
import { bindSealedOrder } from "#scripts/verify-models/models/sealed-order/language.ts";
import { subscriptionLifecycleDeclaration } from "#scripts/verify-models/models/subscription-lifecycle/declaration.ts";
import { bindSubscriptionLifecycle } from "#scripts/verify-models/models/subscription-lifecycle/language.ts";
import { twoWorkersDeclaration } from "#scripts/verify-models/models/two-workers/declaration.ts";
import { bindTwoWorkers } from "#scripts/verify-models/models/two-workers/language.ts";
import {
  controlEvidence,
  type ModelControl,
  type ModelDeclaration,
  type VerificationModule,
} from "#scripts/verify-models/spec.ts";

/* jscpd:ignore-start -- static data, not code */
const EMISSION_CONTEXT = [
  "scripts/verify-models/compiler/language.ts",
  "scripts/verify-models/compiler/data.ts",
  "scripts/verify-models/compiler/emission.ts",
] as const;

const COMPILER_CONTEXT = {
  finite: [...EMISSION_CONTEXT, "scripts/verify-models/compiler/finite.ts"],
  symbolic: [
    ...EMISSION_CONTEXT,
    "verification/ModelRules.tla",
    "scripts/verify-models/compiler/symbolic.ts",
    "scripts/verify-models/fixtures/db.ts",
  ],
} as const;
/* jscpd:ignore-end */

const producers = {
  NotificationFlagLease: () =>
    import("#scripts/verify-models/models/notification-flag-lease/model.ts"),
  SealedOrder: () =>
    import("#scripts/verify-models/models/sealed-order/model.ts"),
  SubscriptionLifecycle: () =>
    import("#scripts/verify-models/models/subscription-lifecycle/model.ts"),
  TwoWorkers: () =>
    import("#scripts/verify-models/models/two-workers/model.ts"),
};

/** Metadata queries do not read English files. A job must bind before it can
 * load a producer or reuse a pass. */
export const modelFrom = <
  const Name extends string,
  const Module extends string,
>(
  load: () => Promise<Record<Name, ModelDataSource>>,
  declaration: ModelDeclaration<Name> & { readonly module: Module },
  bind: (text: ModelText) => unknown,
) => {
  const { module } = declaration;
  const lazy =
    (name: Name): ModelDataSource =>
    async () => {
      plan();
      return (await load())[name]();
    };
  const controls = declaration.controls.map(
    ([name, phase, data, witnesses]): ModelControl => ({
      ...controlEvidence({ name, phase, witnesses }),
      data: lazy(data),
    }),
  );
  const plan = once(() => {
    const text = readModel(module);
    bind(text);
    return { controls: faultPlan(text, controls), text };
  });
  return {
    context: [
      ...COMPILER_CONTEXT[declaration.compiler],
      ...declaration.context,
      `verification/${module}.model`,
    ],
    get controls() {
      return plan().controls;
    },
    data: lazy(declaration.data),
    kind: "model" as const,
    module,
    get text() {
      return plan().text;
    },
    trace: declaration.trace,
  };
};

/** A single declaration supplies source context, observations and fault controls. */
export const VERIFICATION_MODULES = [
  { context: [], kind: "helper", module: "ModelRules" },
  modelFrom(producers.SealedOrder, sealedOrderDeclaration, bindSealedOrder),
  modelFrom(producers.TwoWorkers, twoWorkersDeclaration, bindTwoWorkers),
  modelFrom(
    producers.NotificationFlagLease,
    notificationFlagLeaseDeclaration,
    bindNotificationFlagLease,
  ),
  modelFrom(
    producers.SubscriptionLifecycle,
    subscriptionLifecycleDeclaration,
    bindSubscriptionLifecycle,
  ),
] as const satisfies readonly VerificationModule[];

const MODEL_ENTRIES = VERIFICATION_MODULES.filter(
  (entry) => entry.kind === "model",
);

/** Registered safety models indexed by module name, without helper modules. */
export const MODEL_BY_NAME: ReadonlyMap<
  string,
  (typeof MODEL_ENTRIES)[number]
> = new Map(MODEL_ENTRIES.map((entry) => [entry.module, entry]));

/** A maintained source must declare its role before the tools can assess it. */
export const verificationModuleFor = (file: string): VerificationModule => {
  const declaration = VERIFICATION_MODULES.find(
    (entry) => file === `verification/${entry.module}.tla`,
  );
  if (declaration === undefined) {
    throw new Error(`The TLA source has no declaration: ${file}`);
  }
  return declaration;
};
