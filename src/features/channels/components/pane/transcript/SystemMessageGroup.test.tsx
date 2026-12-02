import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChannelConversationMessage, ChannelSystemMessage } from "@channels/model";
import { WorkspaceSurfaceProvider } from "@workspace/hooks/layout/surface";
import { ChannelPaneProvider } from "../ChannelPaneContext";
import { SystemMessageGroup } from "./SystemMessageGroup";

const resolution: ChannelSystemMessage = {
  id: "m9",
  sequence: 9,
  timestamp: "2026-12-02T18:00:00.000Z",
  sender: { type: "system" },
  content: {
    type: "request_resolved",
    actor: { type: "agent", agentId: "lead" },
    requestSequence: 4,
    reason: "Superseded by the new plan",
  },
};

const request: ChannelConversationMessage = {
  id: "m4",
  sequence: 4,
  timestamp: "2026-12-02T17:00:00.000Z",
  sender: { type: "agent", agentId: "lead" },
  content: "Which certificates should we use?",
  request: true,
};

function render(message: ChannelConversationMessage | undefined) {
  const pane = { agent: () => ({ name: "Lead" }) };
  return renderToStaticMarkup(
    <WorkspaceSurfaceProvider surface="main" panes={[]} onOpen={() => {}}>
      <ChannelPaneProvider value={pane as never}>
        <SystemMessageGroup
          messages={[resolution]}
          message={(sequence) => (sequence === message?.sequence ? message : undefined)}
          showMessage={() => {}}
        />
      </ChannelPaneProvider>
    </WorkspaceSurfaceProvider>,
  ).replace(/<!-- -->/g, "");
}

function text(markup: string) {
  return markup.replace(/<[^>]+>/g, "");
}

describe("request_resolved", () => {
  test("names the request by its action's first plain-text line, truncated, as a link to it", () => {
    const markup = render({
      ...request,
      action:
        "Pick how to get **HTTPS certificates** for the staging and production hosts before Friday\n\nDetails follow.",
    });

    expect(markup).toMatch(
      /<button[^>]*>Pick how to get HTTPS certificates for the staging and…<\/button>/,
    );
    expect(text(markup)).toBe(
      "Lead resolved \u201cPick how to get HTTPS certificates for the staging and\u2026\u201d: Superseded by the new plan",
    );
  });

  test("names a request without an action by its content", () => {
    expect(text(render(request))).toContain(
      "Lead resolved \u201cWhich certificates should we use?\u201d",
    );
  });

  test("falls back to the request's sequence when it isn't loaded", () => {
    const markup = render(undefined);

    expect(markup).not.toContain("<button");
    expect(text(markup)).toBe("Lead resolved request 4: Superseded by the new plan");
  });
});
