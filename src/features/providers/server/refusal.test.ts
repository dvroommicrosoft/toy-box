import { expect, test } from "bun:test";
import { providerRefusal } from "./refusal";

test("recognizes provider-neutral refusal signals", () => {
  expect(
    providerRefusal({
      finishReason: "content_filter",
      text: "The response was blocked.",
    }),
  ).toBe("The response was blocked.");
  expect(
    providerRefusal({
      stopReason: "refusal",
    }),
  ).toBe("The model refused to complete this turn.");
  expect(
    providerRefusal({
      errorCode: "ResponsibleAIPolicyViolation",
    }),
  ).toBe("The model refused to complete this turn.");
});

test("ignores ordinary text and unrelated provider errors", () => {
  expect(providerRefusal({ text: "Implementation complete." })).toBeUndefined();
  expect(providerRefusal({ errorCode: "usageLimitExceeded" })).toBeUndefined();
});
