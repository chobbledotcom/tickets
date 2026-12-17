// effects: pure
/** The shared shape of a state machine this site declares in code.
 *
 * An atlas machine is derived, never hand-drawn. Each module builds its states
 * with real production constructors and discovers edges by running real
 * transition functions (throwing transitions are omitted). The `/admin/schema`
 * page folds over these, so the map updates itself whenever the code changes. */

export type AtlasActor = "owner" | "provider" | "system";

export type SchemaAnomalyKey =
  | "stock_accessory_cycle"
  | "stock_allocation_dangling_ref"
  | "stock_allocation_over_checked_out"
  | "stock_allocation_overlap"
  | "stock_allocation_status_mismatch"
  | "stock_dangling_link"
  | "stock_item_missing_location"
  | "stock_item_missing_pool"
  | "stock_item_retired_with_links"
  | "stock_location_invalid_parent"
  | "stock_location_retired_non_empty"
  | "stock_missing_scan_token"
  | "stock_reserved_unit_without_allocation"
  | "stock_unit_link_quantity"
  | "sumup_checkout_id_mismatch"
  | "sumup_check_time_mismatch"
  | "sumup_unknown_state";

/** One stored row that breaks a declared rule: the rule's key, the record,
 *  and the stored state word beside it. The state word is included when the
 *  rule judges that word. */
export type SchemaAnomaly = {
  readonly key: SchemaAnomalyKey;
  readonly recordId: string;
  readonly state?: string;
};

export type SchemaScanReport = {
  readonly anomalies: readonly SchemaAnomaly[];
  readonly incomplete: readonly ("allocations" | "kits" | "locations")[];
};

export type AtlasEdge = {
  readonly actor: AtlasActor;
  readonly labelKey: string;
  readonly to: string;
};

/** One code-truth fact shown beside a state (a function name, a route). */
export type AtlasFact = {
  readonly labelKey: string;
  readonly value: string;
};

export type AtlasState = {
  readonly detailKey: string;
  readonly edges: readonly AtlasEdge[];
  readonly facts: readonly AtlasFact[];
  readonly id: string;
  readonly labelKey: string;
  /** @unread-fields external-output: adminSchemaAtlasPage serialises each
   * state layout into #schema-atlas-data JSON for the client SVG renderer. */
  readonly layout: { readonly x: number; readonly y: number };
  /** The state a fresh record starts in. */
  readonly start?: true;
};

export type AtlasMachine = {
  readonly id: string;
  readonly introKey: string;
  readonly states: readonly AtlasState[];
  readonly titleKey: string;
};

/** One named transition of a machine: apply it to a state, get the state it
 * produces. A transition refuses an option by throwing. */
export type AtlasTrigger<State> = {
  readonly actor: AtlasActor;
  readonly labelKey: string;
  readonly run: (state: State) => State;
};

/** Run one real transition, treating its documented refusal (it throws) as
 * "this is not an option from here". */
export const attemptTransition = <State>(
  run: (state: State) => State,
  from: State,
): State | null => {
  try {
    return run(from);
  } catch {
    return null;
  }
};

/** The distinct edges of one state. A transition tried against several
 * representative states (keyed and keyless) can produce the same target twice,
 * so duplicates collapse to one edge per label. */
export const dedupeEdges = (edges: readonly AtlasEdge[]): AtlasEdge[] => {
  const seen = new Set<string>();
  return edges.filter((edge) => {
    const key = `${edge.labelKey}->${edge.to}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

export const edgesFromTriggers = <State>(
  triggers: readonly AtlasTrigger<State>[],
  nodeIdOf: (state: State) => string,
  states: readonly State[],
): AtlasEdge[] =>
  dedupeEdges(
    triggers.flatMap((trigger) =>
      states.flatMap((from) => {
        const to = attemptTransition(trigger.run, from);
        return to === null
          ? []
          : [
              {
                actor: trigger.actor,
                labelKey: trigger.labelKey,
                to: nodeIdOf(to),
              },
            ];
      }),
    ),
  );

/** One declared node, with its label and detail keys derived from the
 * machine's own key prefix (`schema.<machine>.state.<id>`). */
export const atlasState = (
  stateKeyPrefix: string,
  id: string,
  layout: AtlasState["layout"],
  edges: readonly AtlasEdge[],
  extra: {
    facts?: readonly AtlasFact[];
    start?: true;
  } = {},
): AtlasState => ({
  detailKey: `${stateKeyPrefix}.${id}.detail`,
  edges,
  facts: extra.facts ?? [],
  id,
  labelKey: `${stateKeyPrefix}.${id}`,
  layout,
  ...(extra.start === true ? { start: extra.start } : {}),
});
