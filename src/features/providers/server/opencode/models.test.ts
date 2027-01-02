import { expect, test } from "bun:test";
import {
  contextWindows,
  isSignedIn,
  toModelConfiguration,
  toModelReference,
  toModels,
} from "./models";
import type { NativeProvider } from "./protocol";

const providers: NativeProvider[] = [
  {
    id: "opencode",
    name: "OpenCode",
    models: {
      "deepseek-v4.1-flash-free": { name: "DeepSeek V4.1 Flash Free", limit: { context: 200_000 } },
    },
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    key: "secret",
    models: {
      "openai/gpt-oss": {
        name: "GPT OSS",
        limit: { context: 128_000 },
        variants: { low: {}, medium: {}, high: {} },
      },
      embed: { name: "Embed", capabilities: { toolcall: false } },
    },
  },
];

test("models that can call tools are listed by provider and select a native model again", () => {
  expect(toModels(providers)).toEqual([
    {
      id: "opencode/deepseek-v4.1-flash-free",
      name: "OpenCode / DeepSeek V4.1 Flash Free",
      provider: "opencode",
    },
    {
      id: "openrouter/openai/gpt-oss",
      name: "OpenRouter / GPT OSS",
      provider: "opencode",
      supportedReasoningEfforts: ["low", "medium", "high"],
      defaultReasoningEffort: "medium",
    },
  ]);
  const reference = { providerID: "openrouter", modelID: "openai/gpt-oss", variant: "high" };
  expect(toModelReference(toModelConfiguration(reference))).toEqual(reference);
  expect(contextWindows(providers).get("openrouter/openai/gpt-oss")).toBe(128_000);
});

test("the CLI's free models alone don't count as signed in", () => {
  expect(isSignedIn(providers.slice(0, 1))).toBe(false);
  expect(isSignedIn([{ ...providers[0]!, key: "secret" }])).toBe(true);
  expect(isSignedIn(providers)).toBe(true);
});
