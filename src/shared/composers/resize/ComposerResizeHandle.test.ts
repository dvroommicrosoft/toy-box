import { expect, test } from "bun:test";
import { resolveComposerHeight } from "./ComposerResizeHandle";

const defaultMax = 88;
const max = 560;

test("a drag above the default ceiling holds that height", () => {
  expect(resolveComposerHeight(240.4, defaultMax, max)).toBe(240);
});

test("a drag back to the default ceiling or below returns to growing with the text", () => {
  expect(resolveComposerHeight(defaultMax, defaultMax, max)).toBeNull();
  expect(resolveComposerHeight(30, defaultMax, max)).toBeNull();
});

test("a drag never holds more than the viewport share", () => {
  expect(resolveComposerHeight(2000, defaultMax, max)).toBe(max);
});

test("a viewport too short to grow keeps the default", () => {
  expect(resolveComposerHeight(200, defaultMax, 80)).toBeNull();
});
