import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { Composer } from "./Composer";
import { useComposerDraft } from "./useComposerDraft";

function FailedComposer({ error }: { error?: string }) {
  const draft = useComposerDraft({ value: "", onValueChange: () => {}, onSend: () => {} });
  return <Composer draft={{ ...draft, error }} label="Message" actions={null} />;
}

const render = (error?: string) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <FailedComposer error={error} />
    </QueryClientProvider>,
  );

test("shows why the last message was not sent", () => {
  const markup = render("Provider is offline");
  expect(markup).toContain('role="alert"');
  expect(markup).toContain("Not sent: Provider is offline");
});

test("shows no alert once a message is delivered", () => {
  expect(render()).not.toContain('role="alert"');
});
