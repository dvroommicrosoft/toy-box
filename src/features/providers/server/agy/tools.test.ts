import { expect, test } from "bun:test";
import { nativeModelId, parseModelId, parseModels } from "./models";
import { serveAgyTools, stopAgyTools } from "./tools";
import { NodeResponse } from "srvx/node";
import { z } from "zod";

// `agy models` output, agy 1.6.7.
const MODELS = `Fetching available models...
gemini-helium-high\tGemini Helium (High)
gemini-helium-low\tGemini Helium (Low)
gemini-4-hydrogen-medium\tGemini Hydrogen (Medium)
`;

test("each model is listed once with its efforts, which select a native model again", () => {
  expect(parseModels(MODELS)).toEqual([
    {
      id: "gemini-helium",
      name: "Gemini Helium",
      provider: "agy",
      supportedReasoningEfforts: ["low", "high"],
      defaultReasoningEffort: "high",
    },
    {
      id: "gemini-4-hydrogen",
      name: "Gemini Hydrogen",
      provider: "agy",
      supportedReasoningEfforts: ["medium"],
      defaultReasoningEffort: "medium",
    },
  ]);
  expect(nativeModelId(parseModelId("gemini-4-hydrogen-medium"))).toBe("gemini-4-hydrogen-medium");
});

test("the MCP server serves a session's tools to its token alone and reports terminal ones", async () => {
  await expectToolRoundTrip();
});

test("the MCP server answers while Nitro's srvx NodeResponse replaces the global Response", async () => {
  const { Response } = globalThis;
  globalThis.Response = NodeResponse as unknown as typeof Response;
  try {
    await expectToolRoundTrip();
  } finally {
    globalThis.Response = Response;
  }
});

async function expectToolRoundTrip() {
  const terminated: string[] = [];
  const { address, dispose } = serveAgyTools({
    tools: [
      {
        name: "finish",
        description: "Finish.",
        parameters: z.object({ text: z.string() }),
        isTerminal: true,
        handler: async (args) => (args as { text: string }).text,
      },
    ],
    onTerminal: (name) => terminated.push(name),
  });
  const call = (method: string, params: object, authorization = address.headers[0]!.value) =>
    fetch(address.url, {
      method: "POST",
      headers: {
        authorization,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });

  expect((await call("tools/list", {}, "Bearer other")).status).toBe(401);
  expect(await (await call("tools/list", {})).json()).toMatchObject({
    result: { tools: [{ name: "finish", _meta: { "antigravity/alwaysLoad": true } }] },
  });
  expect(
    await (await call("tools/call", { name: "finish", arguments: { text: "done" } })).json(),
  ).toMatchObject({ result: { content: [{ type: "text", text: "done" }] } });
  expect(terminated).toEqual(["finish"]);

  dispose();
  expect((await call("tools/list", {})).status).toBe(401);
  await stopAgyTools();
}
