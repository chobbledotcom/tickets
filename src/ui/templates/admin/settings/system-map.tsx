/** The system-map page template: one section per declared machine.
 *
 * The page is complete without JavaScript — every state and its ways forward
 * are rendered as a list. The interactive diagram is a progressive
 * enhancement. The same data, with resolved labels, is embedded once as JSON,
 * and `client/admin/schema-atlas.ts` turns it into an SVG map. */

import type { UnansweredSumupMoney } from "#db/sumup-recovery.ts";
import { requiredMapValue } from "#fp";
import { t } from "#i18n";
import { formatTimeAgo } from "#shared/dates.ts";
import { nowMs } from "#shared/now.ts";
import { SCHEMA_ATLAS_MACHINES } from "#shared/schema-atlas/index.ts";
import type {
  AtlasActor,
  SchemaAnomaly,
  SchemaScanReport,
} from "#shared/schema-atlas/types.ts";
import { settingsPage } from "#templates/admin/settings/page-shell.tsx";
import { JsonScript } from "#templates/components/json-script.tsx";
import { ProseHeading } from "#templates/components/prose-heading.tsx";
import type { AdminSession, Theme } from "#types";

const ACTOR_CLASS: Record<AtlasActor, string> = {
  owner: "schema-actor-owner",
  provider: "schema-actor-provider",
  system: "schema-actor-system",
};

type ViewEdge = {
  readonly actor: AtlasActor;
  readonly label: string;
  readonly to: string;
  readonly toLabel: string;
};

type ViewState = {
  readonly detail: string;
  readonly edges: readonly ViewEdge[];
  readonly facts: readonly { readonly label: string; readonly value: string }[];
  readonly id: string;
  readonly label: string;
  readonly layout: { readonly x: number; readonly y: number };
  readonly start: boolean;
};

type ViewMachine = {
  readonly id: string;
  readonly intro: string;
  readonly states: readonly ViewState[];
  readonly title: string;
};

/** The label an atlas edge shows for the state it names. The atlas spec is
 *  checked by its own test, so a throw here names a spec defect. */
const atlasStateLabel = (
  id: string,
  labels: ReadonlyMap<string, string>,
): string => requiredMapValue(labels, id);

/** Resolve every catalog key once, server-side: the client script receives
 * finished words and does no translation work. */
const viewMachine = (
  machine: (typeof SCHEMA_ATLAS_MACHINES)[number],
): ViewMachine => {
  const labels = new Map(
    machine.states.map((state) => [state.id, t(state.labelKey)]),
  );
  return {
    id: machine.id,
    intro: t(machine.introKey),
    states: machine.states.map((state) => ({
      detail: t(state.detailKey),
      edges: state.edges.map((edge) => ({
        actor: edge.actor,
        label: t(edge.labelKey),
        to: edge.to,
        toLabel: atlasStateLabel(edge.to, labels),
      })),
      facts: state.facts.map((fact) => ({
        label: t(fact.labelKey),
        value: fact.value,
      })),
      id: state.id,
      label: t(state.labelKey),
      layout: state.layout,
      start: state.start === true,
    })),
    title: t(machine.titleKey),
  };
};

/** One state's static entry: what it means, what the code says clears it,
 * and every way the record can move next. */
const StateArticle = ({ state }: { state: ViewState }): JSX.Element => (
  <article class="schema-state" data-schema-state={state.id}>
    <div class="prose">
      <h3>
        {state.label}
        {state.start && ` · ${t("schema.state.start")}`}
      </h3>
      <p>{state.detail}</p>
    </div>
    {state.facts.some(Boolean) && (
      <dl class="schema-facts">
        {state.facts.map((fact) => (
          <>
            <dt>{fact.label}</dt>
            <dd>
              <code>{fact.value}</code>
            </dd>
          </>
        ))}
      </dl>
    )}
    <h4>{t("schema.list.heading")}</h4>
    {state.edges.length ? (
      <ul>
        {state.edges.map((edge) => (
          <li>
            <span class={`schema-actor ${ACTOR_CLASS[edge.actor]}`}>
              {t(`schema.actor.${edge.actor}`)}
            </span>
            {`: ${edge.label} → ${edge.toLabel}`}
          </li>
        ))}
      </ul>
    ) : (
      <p>{t("schema.list.none")}</p>
    )}
  </article>
);

/** One machine: its diagram mount (filled in by the client) and its full
 * static list. */
const MachineSection = ({ machine }: { machine: ViewMachine }): JSX.Element => (
  <section
    class="schema-machine"
    data-schema-atlas-machine={machine.id}
    id={machine.id}
  >
    <div class="prose">
      <h2>{machine.title}</h2>
      <p>{machine.intro}</p>
    </div>
    <div class="schema-widget" data-schema-atlas={machine.id} hidden />
    <p class="schema-widget-hint">{t("schema.widget.hint")}</p>
    {machine.states.map((state) => (
      <StateArticle state={state} />
    ))}
  </section>
);

/* jscpd:ignore-start -- static data, not code */
const ANOMALY_MESSAGE_KEYS: Record<SchemaAnomaly["key"], string> = {
  stock_accessory_cycle: "schema.check.stock_accessory_cycle",
  stock_allocation_dangling_ref: "schema.check.stock_allocation_dangling_ref",
  stock_allocation_over_checked_out:
    "schema.check.stock_allocation_over_checked_out",
  stock_allocation_overlap: "schema.check.stock_allocation_overlap",
  stock_allocation_status_mismatch:
    "schema.check.stock_allocation_status_mismatch",
  stock_dangling_link: "schema.check.stock_dangling_link",
  stock_item_missing_location: "schema.check.stock_item_missing_location",
  stock_item_missing_pool: "schema.check.stock_item_missing_pool",
  stock_item_retired_with_links: "schema.check.stock_item_retired_with_links",
  stock_location_invalid_parent: "schema.check.stock_location_invalid_parent",
  stock_location_retired_non_empty:
    "schema.check.stock_location_retired_non_empty",
  stock_missing_scan_token: "schema.check.stock_missing_scan_token",
  stock_reserved_unit_without_allocation:
    "schema.check.stock_reserved_unit_without_allocation",
  stock_unit_link_quantity: "schema.check.stock_unit_link_quantity",
  sumup_check_time_mismatch: "schema.check.sumup_check_time_mismatch",
  sumup_checkout_id_mismatch: "schema.check.sumup_checkout_id_mismatch",
  sumup_unknown_state: "schema.check.sumup_unknown_state",
};

const INCOMPLETE_CHECK_KEYS: Record<
  SchemaScanReport["incomplete"][number],
  string
> = {
  allocations: "schema.check.incomplete_allocations",
  kits: "schema.check.incomplete_kits",
  locations: "schema.check.incomplete_locations",
};
/* jscpd:ignore-end */

const AtlasReportSection = ({
  children,
  empty,
  heading,
  id,
  intro,
  none,
}: {
  children: JSX.Element | JSX.Element[];
  empty: boolean;
  heading: string;
  id: string;
  intro: string;
  none: string;
}): JSX.Element => (
  <section id={id}>
    <div class="prose">
      <h2>{heading}</h2>
      <p>{intro}</p>
    </div>
    {empty ? <p>{none}</p> : children}
  </section>
);

/** The live answer to the promises above: every row the scan flagged, or
 * the all-clear. Findings name the broken rule, the stored record, and the
 * stored state word when the rule judged one. */
const LiveCheckSection = ({
  anomalies,
  incomplete,
}: SchemaScanReport): JSX.Element => (
  <AtlasReportSection
    empty={anomalies.length === 0 && incomplete.length === 0}
    heading={t("schema.check.heading")}
    id="schema-check"
    intro={t("schema.check.intro")}
    none={t("schema.check.none")}
  >
    <ul>
      {incomplete.map((check) => (
        <li>{t(INCOMPLETE_CHECK_KEYS[check])}</li>
      ))}
      {anomalies.map((anomaly) => (
        <li>
          {t(ANOMALY_MESSAGE_KEYS[anomaly.key])} <code>{anomaly.recordId}</code>
          {anomaly.state !== undefined && (
            <>
              {" "}
              <code>{anomaly.state}</code>
            </>
          )}
        </li>
      ))}
    </ul>
  </AtlasReportSection>
);

/** SumUp checkouts that possibly hold unanswered money: the exact count and
 * the oldest rows. Legal states, not anomalies — but states an operator must
 * see, because nothing else counts them. */
/* jscpd:ignore-start -- second AtlasReportSection call matching LiveCheckSection */
const UnansweredMoneySection = ({
  unanswered,
}: {
  unanswered: UnansweredSumupMoney;
}): JSX.Element => (
  <AtlasReportSection
    empty={unanswered.total === 0}
    heading={t("schema.unanswered.heading")}
    id="schema-unanswered"
    intro={t("schema.unanswered.intro")}
    none={t("schema.unanswered.none")}
  >
    <p>
      {t("schema.unanswered.count", { count: unanswered.total })}
      {unanswered.total > unanswered.rows.length &&
        ` ${t("schema.unanswered.truncated", {
          shown: unanswered.rows.length,
        })}`}
    </p>
    <ul>
      {unanswered.rows.map((row) => (
        <li>
          {t(`schema.sumup_recovery.state.${row.state}`)}
          {" · "}
          {formatTimeAgo(row.createdAt, nowMs()) ?? row.createdAt}{" "}
          <code>{row.referenceIndex}</code>
        </li>
      ))}
    </ul>
  </AtlasReportSection>
);
/* jscpd:ignore-end */

export const adminSchemaAtlasPage = (
  session: AdminSession,
  theme: Theme,
  report: SchemaScanReport,
  unanswered: UnansweredSumupMoney,
): string => {
  const machines = SCHEMA_ATLAS_MACHINES.map(viewMachine);
  return settingsPage(t("schema.title"), "schemaAtlas")(session, theme)(
    <>
      <ProseHeading heading={t("schema.title")}>
        <p>{t("schema.intro")}</p>
      </ProseHeading>
      <div class="prose">
        <p class="schema-legend">
          <strong>{t("schema.legend.heading")}</strong>{" "}
          {(["system", "provider", "owner"] as const).map((actor, index) => (
            <>
              {index > 0 && ", "}
              <span class={`schema-actor ${ACTOR_CLASS[actor]}`}>
                {t(`schema.legend.${actor}`)}
              </span>
            </>
          ))}
          .
        </p>
        {machines.map((machine) => (
          <MachineSection machine={machine} />
        ))}
        <LiveCheckSection {...report} />
        <UnansweredMoneySection unanswered={unanswered} />
      </div>
      <JsonScript id="schema-atlas-data" value={{ machines }} />
    </>,
  );
};
