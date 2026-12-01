import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ComposerInput } from "./ComposerInput";
import { isInsideComposerCodeFence, shouldOpenComposerCodeFenceBeforeInsert } from "./dom";

test("server markup cannot accept edits before hydration attaches the native input", () => {
  const markup = renderToStaticMarkup(
    <ComposerInput value="" onValueChange={() => {}} placeholder="Write a message" />,
  );
  expect(markup).toMatch(/contenteditable="false"/i);
  expect(markup).toContain('aria-disabled="true"');
  expect(markup).toContain('data-placeholder="Write a message"');
  expect(markup).toContain('data-empty="true"');
  expect(markup).not.toContain(">Write a message<");
});

test("recognizes the third backtick before native insertion", () => {
  expect(shouldOpenComposerCodeFenceBeforeInsert("``")).toBe(true);
  expect(shouldOpenComposerCodeFenceBeforeInsert("message\n``")).toBe(true);
  expect(shouldOpenComposerCodeFenceBeforeInsert("message ``")).toBe(false);
  expect(shouldOpenComposerCodeFenceBeforeInsert("```\n``")).toBe(false);
});

test("tracks whether the caret is inside a fenced block", () => {
  expect(isInsideComposerCodeFence("```ts\nconst answer = 42\n")).toBe(true);
  expect(isInsideComposerCodeFence("```ts\nconst answer = 42\n```\n")).toBe(false);
});
