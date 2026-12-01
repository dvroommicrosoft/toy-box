import { splitReferences, type Reference } from "@/shared/references";

/** How the input shows a reference: as an atomic pill, or undefined to leave its source as text. */
export type ComposerReferences = (
  reference: Reference,
) => { title: string; className: string } | undefined;
/** The caret's editable text run, addressed in offsets of `text`. */
export type ComposerSelection = {
  /** Identifies the run across reads. */
  key: Text;
  /** The run after one character of left context ("" at the start), so triggers can test boundaries. */
  text: string;
  caret: number;
  replace: (from: number, to: number, text: string, caretOffset?: number) => boolean;
};

const REFERENCE = "data-composer-reference";
const CARET = "data-composer-caret";
const CODE = "data-composer-code";
const nativeCommands = new WeakSet<HTMLElement>();

export function isNativeComposerCommand(root: HTMLElement): boolean {
  return nativeCommands.has(root);
}

export function isInsideComposerCodeFence(value: string): boolean {
  let inside = false;
  for (const line of value.split("\n")) {
    if (line.startsWith("```")) inside = !inside;
  }
  return inside;
}

export function shouldOpenComposerCodeFenceBeforeInsert(valueBeforeCaret: string): boolean {
  const lineStart = valueBeforeCaret.lastIndexOf("\n") + 1;
  return (
    valueBeforeCaret.slice(lineStart) === "``" &&
    !isInsideComposerCodeFence(valueBeforeCaret.slice(0, -2))
  );
}

function composerCodeRanges(value: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let open: number | undefined;
  let offset = 0;
  const lines = value.split("\n");
  for (const [index, line] of lines.entries()) {
    const length = line.length + Number(index < lines.length - 1);
    if (line.startsWith("```")) {
      if (open === undefined) open = offset;
      else {
        ranges.push([open, offset + length]);
        open = undefined;
      }
    }
    offset += length;
  }
  if (open !== undefined) ranges.push([open, value.length]);
  return ranges;
}

function referenceEnd(reference: Element): Element {
  const next = reference.nextSibling;
  return next instanceof Element && next.hasAttribute(CARET) && next.matches(":empty")
    ? next
    : reference;
}

function childIndex(node: Node): number {
  let index = 0;
  for (let sibling = node.previousSibling; sibling; sibling = sibling.previousSibling) index++;
  return index;
}

/** A ready native surface must be focused synchronously, including on mobile. */
export function focusComposer(root: HTMLElement): void {
  if (!root.isContentEditable) return;
  root.focus();
  if (root.ownerDocument.activeElement !== root) return;
  const range = root.ownerDocument.createRange();
  const last = root.lastChild;
  range.selectNodeContents(
    last instanceof Element &&
      last.hasAttribute(CARET) &&
      last.previousElementSibling?.hasAttribute(REFERENCE)
      ? last
      : root,
  );
  range.collapse(false);
  selectComposerRange(root, range);
}

/** WebKit needs an editable caret stop after a non-editable inline box. No hidden text. */
export function prepareComposer(root: HTMLElement): void {
  for (const caret of root.querySelectorAll(`[${CARET}]:empty`)) {
    const reference = caret.previousSibling;
    if (!(reference instanceof Element) || !reference.hasAttribute(REFERENCE)) caret.remove();
  }
  for (const reference of root.querySelectorAll<HTMLElement>(`[${REFERENCE}]`)) {
    if (reference.contentEditable !== "false") reference.contentEditable = "false";
    if (reference.nextSibling instanceof Element && reference.nextSibling.hasAttribute(CARET))
      continue;
    const caret = root.ownerDocument.createElement("span");
    caret.setAttribute(CARET, "");
    reference.after(caret);
  }
  // A final break only holds an empty last line after a newline. WebKit leaves one after deleting
  // a final reference without a key event, where it would swallow the next deletion.
  const last = root.lastChild;
  if (last?.nodeName === "BR" && last.previousSibling?.nodeName !== "BR") last.remove();
}

export function composerContents(
  document: Document,
  value: string,
  references: ComposerReferences,
  trailingBreak = true,
): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const codeRanges = composerCodeRanges(value);
  function append(text: string, start: number) {
    let offset = start;
    text.split("\n").forEach((line, index) => {
      if (index) {
        fragment.append(document.createElement("br"));
        offset++;
      }
      if (line) {
        const code = codeRanges.some(([from, to]) => offset >= from && offset < to);
        const node = document.createTextNode(line);
        if (code) {
          const span = document.createElement("span");
          span.setAttribute(CODE, "");
          span.className = "bg-muted/70 font-mono text-foreground";
          span.append(node);
          fragment.append(span);
        } else fragment.append(node);
        offset += line.length;
      }
    });
  }
  // References without a pill stay in the text around them.
  let offset = 0;
  for (const segment of splitReferences(value)) {
    if (typeof segment === "string") {
      append(segment, offset);
      offset += segment.length;
      continue;
    }
    const source = value.slice(segment.from, segment.to);
    const pill = references(segment);
    if (!pill) {
      append(source, offset);
      offset += source.length;
      continue;
    }
    const span = document.createElement("span");
    span.contentEditable = "false";
    span.setAttribute(REFERENCE, source);
    span.textContent = segment.label;
    span.title = pill.title;
    span.className = pill.className;
    span.setAttribute("aria-label", pill.title);
    fragment.append(span);
    offset += source.length;
  }
  // Native editing needs a final, non-content BR to display an empty last line.
  if (trailingBreak && value.endsWith("\n")) fragment.append(document.createElement("br"));
  return fragment;
}

/** Only text and the original source of non-editable references cross the input boundary. */
export function composerValue(root: Node, includeTrailingBreak = false): string {
  return [...root.childNodes]
    .map((node, index) => {
      if (node.nodeType === 3) return node.textContent ?? "";
      if (node instanceof Element && node.hasAttribute(REFERENCE))
        return node.getAttribute(REFERENCE);
      if (node.nodeName === "BR") {
        let next = node.nextSibling;
        while (next?.nodeType === 3 && !next.textContent) next = next.nextSibling;
        return next || includeTrailingBreak ? "\n" : "";
      }
      const line = index > 0 && ["DIV", "P"].includes(node.nodeName) ? "\n" : "";
      return line + composerValue(node, includeTrailingBreak || node.nextSibling !== null);
    })
    .join("");
}

function prefixValue(root: HTMLElement, node: Node, offset: number): string {
  const range = root.ownerDocument.createRange();
  range.selectNodeContents(root);
  range.setEnd(node, offset);
  return composerValue(range.cloneContents(), true);
}

export function composerTextBefore(root: HTMLElement, range: Range): string {
  return prefixValue(root, range.startContainer, range.startOffset);
}

export function composerTextAfter(root: HTMLElement, range: Range): string {
  return composerValue(root).slice(composerTextBefore(root, range).length);
}

export function selectComposerOffset(root: HTMLElement, offset: number): void {
  let position = 0;
  function point(node: Node): [Node, number] | undefined {
    if (node.nodeType === 3) {
      const length = node.textContent?.length ?? 0;
      if (offset <= position + length) return [node, offset - position];
      position += length;
      return;
    }
    if (node instanceof Element && node.hasAttribute(REFERENCE)) {
      const length = (node.getAttribute(REFERENCE) ?? "").length;
      if (offset <= position) return [node.parentNode!, childIndex(node)];
      if (offset < position + length) return [node.parentNode!, childIndex(node)];
      position += length;
      if (offset === position) return [node.parentNode!, childIndex(node) + 1];
      return;
    }
    if (node.nodeName === "BR") {
      const parent = node.parentNode!;
      const index = childIndex(node);
      if (offset === position) return [parent, index];
      position++;
      if (offset === position) return [parent, index + 1];
      return;
    }
    for (const [index, child] of [...node.childNodes].entries()) {
      if (index > 0 && child instanceof Element && ["DIV", "P"].includes(child.nodeName)) {
        if (offset === position) return [node, index];
        position++;
      }
      const found = point(child);
      if (found) return found;
    }
    if (offset === position) return [node, node.childNodes.length];
  }
  const found = point(root);
  if (!found) return;
  const range = root.ownerDocument.createRange();
  range.setStart(...found);
  range.collapse(true);
  selectComposerRange(root, range);
}

/** The selected range, widened to whole references. */
export function selectedComposerRange(root: HTMLElement): Range | undefined {
  const selection = root.ownerDocument.getSelection();
  if (
    selection?.rangeCount &&
    root.contains(selection.anchorNode) &&
    root.contains(selection.focusNode)
  ) {
    return atomicRange(root, selection.getRangeAt(0).cloneRange());
  }
}

function atomicRange(root: HTMLElement, range: Range): Range {
  const startNode = range.startContainer;
  const endNode = range.endContainer;
  const start = (startNode instanceof Element ? startNode : startNode.parentElement)?.closest(
    `[${REFERENCE}]`,
  );
  const previous = range.collapsed ? undefined : range.endContainer.childNodes[range.endOffset - 1];
  const end =
    (endNode instanceof Element ? endNode : endNode.parentElement)?.closest(`[${REFERENCE}]`) ??
    (previous instanceof Element && previous.hasAttribute(REFERENCE) ? previous : null);
  if (start && root.contains(start)) range.setStartBefore(start);
  if (end && root.contains(end)) {
    range.setEndAfter(referenceEnd(end));
  }
  return range;
}

/** The empty caret box belongs to its reference, including in native deletion/undo. */
function composerDeletion(
  root: HTMLElement,
  backwards: boolean,
  intended?: Range,
): Range | undefined {
  const range = intended ? atomicRange(root, intended) : selectedComposerRange(root);
  if (!range) return;
  if (!range.collapsed)
    return range.cloneContents().querySelector(`[${REFERENCE}]`) ? range : undefined;
  const node = range.startContainer;
  const offset = range.startOffset;
  const parent = node instanceof Element ? node : node.parentElement;
  const caret = parent?.closest(`[${CARET}]`);
  let adjacent: Node | null | undefined;
  if (backwards && caret?.matches(":empty")) adjacent = caret.previousSibling;
  else if (node.nodeType === 3) {
    if (offset !== (backwards ? 0 : node.textContent?.length)) return;
    adjacent = backwards ? node.previousSibling : node.nextSibling;
  } else adjacent = node.childNodes[offset - Number(backwards)];
  while (adjacent?.nodeType === 3 && !adjacent.textContent)
    adjacent = backwards ? adjacent.previousSibling : adjacent.nextSibling;
  if (
    backwards &&
    adjacent instanceof Element &&
    adjacent.hasAttribute(CARET) &&
    adjacent.matches(":empty")
  )
    adjacent = adjacent.previousSibling;
  if (!(adjacent instanceof Element) || !adjacent.hasAttribute(REFERENCE)) return;
  range.setStartBefore(adjacent);
  range.setEndAfter(referenceEnd(adjacent));
  return range;
}

/** Empty caret decorations must not survive a native deletion as phantom blank lines. */
function prepareComposerEdit(root: HTMLElement, range: Range): void {
  if (!range.collapsed) {
    for (const caret of root.querySelectorAll(`[${CARET}]:empty`)) {
      if (range.intersectsNode(caret)) caret.remove();
    }
  }
  selectComposerRange(root, range);
}

function selectComposerRange(root: HTMLElement, range: Range): void {
  const selection = root.ownerDocument.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/** Only reference-intersecting intents need intervention. Native ranges win over inference. */
export function composerInputDeletion(root: HTMLElement, event: InputEvent): Range | undefined {
  if (nativeCommands.has(root)) return;
  const target = event.getTargetRanges?.()[0];
  let intended: Range | undefined;
  if (target && root.contains(target.startContainer) && root.contains(target.endContainer)) {
    intended = root.ownerDocument.createRange();
    intended.setStart(target.startContainer, target.startOffset);
    intended.setEnd(target.endContainer, target.endOffset);
  }
  const range = composerDeletion(root, event.inputType.endsWith("Backward"), intended);
  return range?.cloneContents().querySelector(`[${CARET}]:empty`) ? range : undefined;
}

/** The command owns browser workarounds and rejects synchronously reentrant commands. */
export function insertComposerText(
  root: HTMLElement,
  range: Range,
  text: string,
  references: ComposerReferences,
  caretOffset?: number,
  code = false,
): boolean {
  if (
    nativeCommands.has(root) ||
    !root.isContentEditable ||
    !root.contains(range.commonAncestorContainer)
  )
    return false;
  const command = range.startContainer;
  const codeSpan = (command instanceof Element ? command : command.parentElement)?.closest(
    `[${CODE}]`,
  );
  if (
    code &&
    text &&
    !text.includes("\n") &&
    range.collapsed &&
    codeSpan &&
    root.contains(codeSpan)
  ) {
    root.focus();
    if (root.ownerDocument.activeElement !== root) return false;
    prepareComposerEdit(root, range);
    nativeCommands.add(root);
    try {
      return root.ownerDocument.execCommand("insertText", false, text);
    } catch (error) {
      console.error("Native composer edit failed:", error);
      return false;
    } finally {
      nativeCommands.delete(root);
      prepareComposer(root);
    }
  }
  const prefixLength =
    caretOffset === undefined
      ? undefined
      : prefixValue(root, range.startContainer, range.startOffset).length;
  root.focus();
  if (root.ownerDocument.activeElement !== root) return false;
  prepareComposerEdit(root, range);
  const tail = range.cloneRange();
  tail.selectNodeContents(root);
  tail.setStart(range.endContainer, range.endOffset);
  const container = root.ownerDocument.createElement("div");
  const contents = composerContents(
    root.ownerDocument,
    text,
    references,
    !composerValue(tail.cloneContents()),
  );
  if (code && text) {
    const span = root.ownerDocument.createElement("span");
    span.setAttribute(CODE, "");
    span.className = "bg-muted/70 font-mono text-foreground";
    span.append(contents);
    container.append(span);
  } else container.append(contents);
  // WebKit's undo duplicates spans inserted as non-editable; restore atomicity after the command.
  for (const reference of container.querySelectorAll(`[${REFERENCE}]`))
    reference.removeAttribute("contenteditable");
  nativeCommands.add(root);
  let applied = false;
  try {
    applied = root.ownerDocument.execCommand(
      text ? "insertHTML" : "delete",
      false,
      container.innerHTML,
    );
  } catch (error) {
    console.error("Native composer edit failed:", error);
  } finally {
    nativeCommands.delete(root);
    prepareComposer(root);
  }
  if (applied && prefixLength !== undefined && caretOffset !== undefined)
    selectComposerOffset(root, prefixLength + caretOffset);
  return applied;
}

export function selectedComposerText(root: HTMLElement, range: Range): string {
  const value = composerValue(root);
  const from = prefixValue(root, range.startContainer, range.startOffset).length;
  const to = prefixValue(root, range.endContainer, range.endOffset).length;
  return value.slice(from, to);
}

/** A completion edits a native text run, never a projected document or a reference's label. */
export function composerSelection(
  root: HTMLElement,
  insert: (range: Range, text: string, caretOffset?: number) => boolean,
): ComposerSelection | undefined {
  const range = selectedComposerRange(root);
  if (!range?.collapsed || root.ownerDocument.activeElement !== root) return;
  let node = range.startContainer;
  let caret = range.startOffset;
  if (node.nodeType !== 3) {
    const before = node.childNodes[caret - 1];
    const after = node.childNodes[caret];
    if (before?.nodeType === 3) {
      node = before;
      caret = before.textContent?.length ?? 0;
    } else if (after?.nodeType === 3) {
      node = after;
      caret = 0;
    } else return;
  }
  if (node.parentElement?.closest(`[${REFERENCE}]`)) return;
  let first = node as Text;
  while (first.previousSibling?.nodeType === 3) {
    first = first.previousSibling as Text;
    caret += first.length;
  }
  const nodes: Text[] = [];
  for (let current: Node | null = first; current?.nodeType === 3; current = current.nextSibling)
    nodes.push(current as Text);
  const prefix = prefixValue(root, first, 0).slice(-1);
  const text = prefix + nodes.map((text) => text.data).join("");
  function point(offset: number): [Text, number] {
    let remaining = offset - prefix.length;
    for (const text of nodes) {
      if (remaining <= text.length) return [text, remaining];
      remaining -= text.length;
    }
    const last = nodes.at(-1)!;
    return [last, last.length];
  }
  return {
    key: first,
    text,
    caret: caret + prefix.length,
    replace(from, to, value, caretOffset) {
      if (from < prefix.length || !nodes.every((node) => root.contains(node))) return false;
      const replacement = root.ownerDocument.createRange();
      replacement.setStart(...point(from));
      replacement.setEnd(...point(to));
      return insert(replacement, value, caretOffset);
    },
  };
}
