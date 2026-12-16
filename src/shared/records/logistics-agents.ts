/**
 * The logistics-agent record: its table and its one write rule. The agents
 * list is the settings page at /admin/logistics.
 */

import { clearLogisticsAgentReferences } from "#db/logistics.ts";
import {
  type LogisticsAgentInput,
  logisticsAgents,
} from "#db/logistics-agents.ts";
import { records } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import { agentUsers } from "#db/user-agents.ts";
import { LOGISTICS_AGENT_FIELDS } from "#shared/records/logistics-agent-fields.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import type { LogisticsAgent } from "#types";

export const logisticsAgentRecord = defineNamedRowRecord<
  RecordShapeOf<LogisticsAgent, LogisticsAgentInput>
>()({
  activityName: "Logistics agent",
  fields: LOGISTICS_AGENT_FIELDS,
  getAll: logisticsAgents.getAll,
  nameLabel: "logistics.name_label",
  onDelete: async (id) => {
    await clearLogisticsAgentReferences(id);
    // single-assignment-ignore: clears agent-user rows from database table
    await agentUsers.clear(id);
    // single-assignment-ignore: deletes logistics-agent row from database table
    await records.logistics_agents.delete(id);
  },
  surface: "settingsLogistics",
  table: tables.logistics_agents,
});
