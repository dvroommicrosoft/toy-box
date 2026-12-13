import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Attachment } from "@/shared/attachments/model";
import { useViewport } from "@/shared/hooks/useViewport";
import { useAttachments } from "./attachments/useAttachments";
import type { ComposerInputHandle } from "./input/ComposerInput";

/** What a composer sends: the draft's trimmed text and its attachments. */
export type ComposerMessage = { content: string; attachments?: Attachment[] };

/** Delivers a message; a returned promise that rejects hands the message back to the composer
 *  with its reason. */
type ComposerSend = (message: ComposerMessage) => void | Promise<unknown>;

export type ComposerDraft = ReturnType<typeof useComposerDraft>;

/** One message being written: host-owned text plus images, sent together and then cleared. */
export function useComposerDraft({
  value,
  onValueChange,
  onSend,
  disabled = false,
  autoFocus = true,
  attachments: attachmentOptions,
}: {
  value: string;
  onValueChange: (value: string) => void;
  /** Where Enter and the send button deliver the draft. */
  onSend: ComposerSend;
  disabled?: boolean;
  /** Whether a desktop composer takes focus once ready; one that opens on hover waits for a click. */
  autoFocus?: boolean;
  /** The files it takes, which are images of any size unless given. */
  attachments?: Parameters<typeof useAttachments>[0];
}) {
  const inputRef = useRef<ComposerInputHandle>(null);
  const attachments = useAttachments(attachmentOptions);
  /** Why the latest delivery failed, until the next one starts. */
  const [error, setError] = useState<string>();
  const { hydrated, isMobile } = useViewport();
  const canSubmit =
    !disabled &&
    attachments.pendingCount === 0 &&
    (value.trim() !== "" || attachments.items.length > 0);

  // Desktop composers take focus once ready; mobile waits for a tap rather than raising a keyboard.
  useEffect(() => {
    if (autoFocus && hydrated && !isMobile && !disabled) inputRef.current?.focus();
  }, [autoFocus, hydrated, isMobile, disabled]);

  // Edits can follow one another, or a send's settlement, before a render, so they build on the
  // draft as it is then.
  const current = useRef({ value, images: attachments.items.length });
  useLayoutEffect(() => {
    current.current = { value, images: attachments.items.length };
  });

  /** Replaces the text, which starts a new editing history. */
  function setValue(text: string) {
    current.current = { ...current.current, value: text };
    onValueChange(text);
  }

  /** Puts messages back after the draft's text and images, such as queued input to edit. */
  function append(...messages: ComposerMessage[]) {
    if (messages.length === 0) return;
    setValue(
      [current.current.value, ...messages.map(({ content }) => content)]
        .filter((text) => text.trim())
        .join("\n\n"),
    );
    attachments.append(messages.flatMap((message) => message.attachments ?? []));
  }

  /** Shows a delivery's failure, including one sent from outside the draft such as a quick reply. */
  function track(delivery: void | Promise<unknown>): Promise<unknown> {
    setError(undefined);
    const settled = Promise.resolve(delivery);
    void settled.catch((reason: unknown) =>
      setError(reason instanceof Error ? reason.message : String(reason)),
    );
    return settled;
  }

  /** Sends the draft as one message, to `onSend` unless given elsewhere, and starts the next. */
  function submit(send: ComposerSend = onSend): boolean {
    if (!canSubmit || inputRef.current?.isComposing()) return false;
    const message = {
      content: value.trim(),
      attachments: attachments.items.length > 0 ? attachments.items : undefined,
    };
    const delivery = track(send(message));
    setValue("");
    attachments.clear();
    inputRef.current?.focus();
    // A failed message returns to the composer, unless another has been started since.
    void delivery.catch(() => {
      if (!current.current.value.trim() && current.current.images === 0) append(message);
    });
    return true;
  }

  return {
    value,
    attachments,
    canSubmit,
    error,
    setValue,
    append,
    submit,
    track,
    focus: () => inputRef.current?.focus(),
    inputProps: {
      ref: inputRef,
      onValueChange: setValue,
      disabled,
      onPaste: attachments.handlePaste,
    },
  };
}
