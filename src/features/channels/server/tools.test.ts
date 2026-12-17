import { expect, test } from "bun:test";
import { CHANNEL_ACTION_MAX_LENGTH, CHANNEL_DISABLEABLE_TOOLS } from "@channels/model";
import { channelLeadTools, channelMemberTools, channelTools } from "./tools";

test("only leads receive nonterminal channel, task, routine, artifact, and member tools", () => {
  for (const name of [
    "update_channel",
    "edit_channel_tasks",
    "set_routine",
    "delete_routine",
    "remove_channel_artifact",
    "update_channel_member",
    "remove_channel_member",
    "message_channel_lead",
  ]) {
    const tool = channelLeadTools.find((tool) => tool.name === name);
    expect(tool).toBeDefined();
    expect(tool?.isTerminal).not.toBe(true);
    expect([...channelMemberTools, ...channelTools].some((tool) => tool.name === name)).toBe(false);
  }
});

test("leads and sessions can create channels, including on the owner's other servers", () => {
  for (const tools of [channelLeadTools, channelTools]) {
    const create = tools.find(({ name }) => name === "create_channel");
    const input = {
      name: "Apple",
      server: "Studio",
      model: { provider: "copilot", name: "gpt-5.5" },
    };
    expect(create?.parameters?.safeParse(input).success).toBe(true);
  }
  expect(channelMemberTools.some(({ name }) => name === "create_channel")).toBe(false);
});

test("only the lead's messages can request input", () => {
  const sendLead = channelLeadTools.find(({ name }) => name === "send_channel_message");
  const sendMember = channelMemberTools.find(({ name }) => name === "send_channel_message");
  const flagged = { content: "Which color?", request: true };

  expect(sendLead?.parameters?.parse(flagged)).toEqual(flagged);
  expect(sendMember?.parameters?.parse(flagged)).toEqual({ content: "Which color?" });
});

test("suggested replies parse only with a lead request", () => {
  const sendLead = channelLeadTools.find(({ name }) => name === "send_channel_message");
  const parameters = sendLead?.parameters;
  const replies = ["Yes", "Not yet"];

  expect(parameters?.parse({ content: "Ship it?", request: true, replies })).toEqual({
    content: "Ship it?",
    request: true,
    replies,
  });
  expect(parameters?.safeParse({ content: "Ship it?", replies }).success).toBe(false);
});

test("a lead's action carries replies, and members cannot attach one", () => {
  const sendLead = channelLeadTools.find(({ name }) => name === "send_channel_message");
  const sendMember = channelMemberTools.find(({ name }) => name === "send_channel_message");
  const asked = { content: "Long report…", action: "Approve the release?", replies: ["Yes", "No"] };

  expect(sendLead?.parameters?.parse(asked)).toEqual(asked);
  const command = `Run:\n\n\`\`\`sh\n${"x".repeat(CHANNEL_ACTION_MAX_LENGTH - 16)}\n\`\`\``;
  expect(command).toHaveLength(CHANNEL_ACTION_MAX_LENGTH);
  expect(sendLead?.parameters?.safeParse({ ...asked, action: command }).success).toBe(true);
  expect(sendLead?.parameters?.safeParse({ ...asked, action: `${command}x` }).success).toBe(false);
  expect(sendMember?.parameters?.parse(asked)).toEqual({ content: "Long report…" });
});

test("lead and member agents can resolve their own requests", () => {
  for (const tools of [channelLeadTools, channelMemberTools]) {
    const resolveQuestion = tools.find(({ name }) => name === "resolve_question");
    expect(resolveQuestion?.parameters?.parse({ requestId: 12 })).toEqual({ requestId: 12 });
    expect(
      resolveQuestion?.parameters?.parse({ requestId: 12, reason: "Answered in a review." }),
    ).toEqual({ requestId: 12, reason: "Answered in a review." });
    expect(resolveQuestion?.parameters?.safeParse({ requestId: 12, extra: true }).success).toBe(
      false,
    );
  }
});

test.each(["lead", "member"] as const)(
  "%s agents can finish idle, waiting, or waiting with a bounded follow-up, ending the turn",
  (role) => {
    const tools = role === "lead" ? channelLeadTools : channelMemberTools;
    const finish = tools.find(({ name }) => name === "finish_agent_turn");
    const parameters = finish?.parameters;
    expect(finish?.isTerminal).toBe(true);
    expect(parameters).toBeDefined();

    for (const input of [
      {},
      { waitingFor: "CI to finish" },
      ...[5, 20, 120].map((wakeAfterMinutes) => ({
        waitingFor: "CI to finish",
        wakeAfterMinutes,
      })),
    ]) {
      expect(parameters?.parse(input)).toEqual(input);
    }

    for (const input of [
      { wakeAfterMinutes: 20 },
      { waitingFor: " " },
      { waitingFor: " ", wakeAfterMinutes: 20 },
      { waitingFor: "CI to finish", extra: true },
      ...[4, 121, 5.5].map((wakeAfterMinutes) => ({
        waitingFor: "CI to finish",
        wakeAfterMinutes,
      })),
    ]) {
      expect(parameters?.safeParse(input).success).toBe(false);
    }
  },
);

test("a channel can disable every lead and member tool except reading and finishing a turn", () => {
  const names = new Set([...channelLeadTools, ...channelMemberTools].map(({ name }) => name));
  names.delete("read_channel");
  names.delete("finish_agent_turn");
  expect<string[]>([...CHANNEL_DISABLEABLE_TOOLS].toSorted()).toEqual([...names].toSorted());
});
