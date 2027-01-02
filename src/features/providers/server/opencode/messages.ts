import type { SessionEvent, SessionMessage } from "@sessions/model";
import { decodeSystemMessage, encodeSystemMessage } from "@sessions/model/systemMessages";
import type { Attachment } from "@/shared/attachments/model";
import type { OpenCodePart } from "./protocol";

type InputPart = { type: "text"; text: string } | { type: "file"; mime: string; url: string };

/** History keeps a prompt's text as one part, so a system message's display is its first line. */
export function encodeInput(message: SessionMessage): InputPart[] {
  if (message.role === "system")
    return [{ type: "text", text: `${encodeSystemMessage(message.content)}\n${message.prompt}` }];
  return [
    { type: "text", text: message.content },
    ...(message.attachments ?? []).map(({ mimeType, base64 }) => ({
      type: "file" as const,
      mime: mimeType,
      url: `data:${mimeType};base64,${base64}`,
    })),
  ];
}

export function decodeInput(
  text: string,
  identity: { timestamp: string; clientId?: string },
  attachments: Attachment[] = [],
): SessionEvent {
  const system = decodeSystemMessage(text.split("\n", 1)[0]!);
  if (system) return { type: "system_message", content: system, ...identity };
  return {
    type: "user_message",
    content: text,
    rewindable: true,
    ...identity,
    ...(attachments.length ? { attachments } : {}),
  };
}

export function readImages(files: readonly { mime: string; url: string }[]): Attachment[] {
  return files.flatMap(({ mime, url }) => {
    const base64 = mime.startsWith("image/") && /^data:[^,]*;base64,(.*)$/s.exec(url)?.[1];
    return base64 ? [{ mimeType: mime, base64 }] : [];
  });
}

export function inputImages(parts: readonly OpenCodePart[]): Attachment[] {
  return readImages(parts.filter((part) => part.type === "file"));
}
