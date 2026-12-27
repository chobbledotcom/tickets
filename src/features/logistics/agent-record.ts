/**
 * The logistics-agent record: its table and its one write rule. The agents
 * list is the settings page at /admin/logistics.
 */

import { records } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import { agentUsers } from "#db/user-agents.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import type { LogisticsAgent } from "#types";
import { LOGISTICS_AGENT_FIELDS } from "./agent-fields.ts";
import { type LogisticsAgentInput, logisticsAgents } from "./agents-db.ts";
import { clearLogisticsAgentReferences } from "./db.ts";

export const logisticsAgentRecord = defineNamedRowRecord<
  RecordShapeOf<LogisticsAgent, LogisticsAgentInput>
>()({
  activityName: "Logistics agent",
  fields: LOGISTICS_AGENT_FIELDS,
  getAll: logisticsAgents.getAll,
  nameLabel: "logistics.name_label",
  onDelete: async (id) => {
    await clearLogisticsAgentReferences(id);
    await agentUsers.removeAll(id);
    await records.logistics_agents.remove(id);
  },
  surface: "settingsLogistics",
  table: tables.logistics_agents,
});
