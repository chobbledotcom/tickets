// effects: pure
/** What a new preview needs to be set up: the shared owner login and the
 * sandbox keys of each payment provider, read from the build environment. */

import { requiredMapValue } from "#fp";
import type {
  Owner,
  ProviderPlan,
  SitePlan,
} from "#scripts/preview/configure.ts";
import { readEnvValues } from "#scripts/preview/env-values.ts";
import { mapped } from "#scripts/preview/steps.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";

const STRIPE_KEY = "STRIPE_SECRET_KEY";
const STRIPE_TEST_KEY_PREFIX = "sk_test_";

const OWNER_VARIABLES = [
  "PREVIEW_OWNER_PASSWORD",
  "PREVIEW_OWNER_USERNAME",
] as const;

type ProviderSpec = {
  envFields: Readonly<Record<string, string>>;
  id: string;
  staticFields?: Readonly<Record<string, string>>;
};

/** The payment providers in the order setup saves them. The last provider
 * stays the active one. */
const PROVIDER_SPECS: readonly ProviderSpec[] = [
  {
    envFields: {
      sumupApiKey: "SUMUP_API_KEY",
      sumupMerchantCode: "SUMUP_MERCHANT_CODE",
    },
    id: "sumup",
  },
  {
    envFields: {
      squareAccessToken: "SQUARE_ACCESS_TOKEN",
      squareLocationId: "SQUARE_LOCATION_ID",
    },
    id: "square",
    staticFields: { squareSandbox: "on" },
  },
  {
    envFields: { stripeSecretKey: STRIPE_KEY },
    id: "stripe",
  },
];

const PLAN_VARIABLES = [
  ...OWNER_VARIABLES,
  ...PROVIDER_SPECS.flatMap(({ envFields }) => Object.values(envFields)),
];

/** A preview takes payments and sends mail, so it only ever holds a Stripe
 * test key. */
const stripeTestKey = (values: Map<string, string>): Result<string> => {
  const key = requiredMapValue(values, STRIPE_KEY);
  return key.startsWith(STRIPE_TEST_KEY_PREFIX)
    ? okResult(key)
    : errorResult(
        `${STRIPE_KEY} must be a Stripe test key. It starts with ${STRIPE_TEST_KEY_PREFIX}.`,
      );
};

/** The Stripe key that the cleanup uses to delete the webhooks of a preview. */
export const readStripeKey = (
  getEnv: (key: string) => string | undefined,
): Result<string> => {
  const values = readEnvValues(getEnv, [STRIPE_KEY]);
  return values.ok ? stripeTestKey(values.value) : values;
};

const ownerFrom = (values: Map<string, string>): Owner => ({
  password: requiredMapValue(values, "PREVIEW_OWNER_PASSWORD"),
  username: requiredMapValue(values, "PREVIEW_OWNER_USERNAME"),
});

const providerFrom = (
  values: Map<string, string>,
  spec: ProviderSpec,
): ProviderPlan => ({
  fields: {
    ...Object.fromEntries(
      Object.entries(spec.envFields).map(([field, envName]) => [
        field,
        requiredMapValue(values, envName),
      ]),
    ),
    ...spec.staticFields,
  },
  id: spec.id,
});

/** The owner login that the seed command uses. */
export const readOwner = (
  getEnv: (key: string) => string | undefined,
): Result<Owner> => mapped(readEnvValues(getEnv, OWNER_VARIABLES), ownerFrom);

/** The owner login and the providers, in the order that the setup saves them.
 * The last provider stays the active one. */
export const readSitePlan = (
  getEnv: (key: string) => string | undefined,
): Result<SitePlan> => {
  const values = readEnvValues(getEnv, PLAN_VARIABLES);
  if (!values.ok) return values;
  return mapped(stripeTestKey(values.value), () => ({
    owner: ownerFrom(values.value),
    providers: PROVIDER_SPECS.map((spec) => providerFrom(values.value, spec)),
  }));
};
