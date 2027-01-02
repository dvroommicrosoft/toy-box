import { expect, test } from "bun:test";
import { nativeModelId, parseModelId, parseModels } from "./models";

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
