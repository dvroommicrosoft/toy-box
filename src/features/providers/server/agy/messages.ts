import type { SessionEvent, SessionMessage } from "@sessions/model";
import { decodeSystemMessage, encodeSystemMessage } from "@sessions/model/systemMessages";
import type { Attachment } from "@/shared/attachments/model";
import type { ContentBlock } from "../acp/protocol";

/** History keeps a prompt's text as one message, so a system message's display is its first line. */
export function encodeInput(message: SessionMessage): ContentBlock[] {
  if (message.role === "system")
    return [{ type: "text", text: `${encodeSystemMessage(message.content)}\n${message.prompt}` }];
  return [
    { type: "text", text: message.content },
    ...(message.attachments ?? []).map(({ mimeType, base64 }) => ({
      type: "image" as const,
      mimeType,
      data: base64,
    })),
  ];
}

export function decodeInput(
  text: string,
  identity: { timestamp?: string; clientId?: string },
  attachments: readonly Attachment[] = [],
): SessionEvent {
  const system = decodeSystemMessage(text.split("\n", 1)[0]!);
  if (system) return { type: "system_message", content: system, ...identity };
  return {
    type: "user_message",
    content: text,
    rewindable: false,
    ...identity,
    ...(attachments.length ? { attachments: [...attachments] } : {}),
  };
}
