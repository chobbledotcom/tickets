import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { agentUsers, userAgents } from "#db/user-agents.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("db user-agents", { db: true }, () => {
  it("getUserAgentIds returns [] when none assigned", async () => {
    expect(await userAgents.getIds(42)).toEqual([]);
  });

  it("setUserAgentIds persists the links, ascending", async () => {
    await userAgents.setIds(1, [3, 1, 2]);
    expect(await userAgents.getIds(1)).toEqual([1, 2, 3]);
  });

  it("setUserAgentIds dedupes repeated ids", async () => {
    await userAgents.setIds(1, [5, 5, 7]);
    expect(await userAgents.getIds(1)).toEqual([5, 7]);
  });

  it("setUserAgentIds replaces the previous set", async () => {
    await userAgents.setIds(1, [1, 2, 3]);
    await userAgents.setIds(1, [9]);
    expect(await userAgents.getIds(1)).toEqual([9]);
  });

  it("setUserAgentIds with [] clears all links", async () => {
    await userAgents.setIds(1, [1, 2]);
    await userAgents.setIds(1, []);
    expect(await userAgents.getIds(1)).toEqual([]);
  });

  it("links are scoped per user", async () => {
    await userAgents.setIds(1, [1, 2]);
    await userAgents.setIds(2, [2, 3]);
    expect(await userAgents.getIds(1)).toEqual([1, 2]);
    expect(await userAgents.getIds(2)).toEqual([2, 3]);
  });

  it("clearUserAgentLinksForAgent removes that agent from every user", async () => {
    await userAgents.setIds(1, [1, 2]);
    await userAgents.setIds(2, [2, 3]);
    await agentUsers.removeAll(2);
    expect(await userAgents.getIds(1)).toEqual([1]);
    expect(await userAgents.getIds(2)).toEqual([3]);
  });

  it("setAgentUserIds persists the links, ascending", async () => {
    await agentUsers.setIds(4, [8, 6, 7]);
    expect(await agentUsers.getIds(4)).toEqual([6, 7, 8]);
  });

  it("setAgentUserIds replaces the previous set", async () => {
    await agentUsers.setIds(4, [6, 7]);
    await agentUsers.setIds(4, [9]);
    expect(await agentUsers.getIds(4)).toEqual([9]);
  });

  it("links set from the user side are visible from the agent side", async () => {
    await userAgents.setIds(1, [4, 5]);
    await userAgents.setIds(2, [4]);
    expect(await agentUsers.getIds(4)).toEqual([1, 2]);
    expect(await agentUsers.getIds(5)).toEqual([1]);
  });
});
