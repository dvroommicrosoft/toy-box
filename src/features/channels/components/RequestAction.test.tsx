import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { RequestAction } from "./RequestAction";

const action = `Run the staging migration, then reply **Done**:

\`\`\`sh
bun run db:migrate --env staging \\
  --confirm 2026_12_01_channel_actions
\`\`\`

If it prints \`already applied\`, reply Skip.`;

describe("RequestAction", () => {
  test("a pending action shows its command in a code block with Copy only", () => {
    const markup = renderToStaticMarkup(<RequestAction action={action} />);

    expect(markup).toContain('data-streamdown="code-block"');
    expect(markup).toContain("--confirm 2026_12_01_channel_actions");
    expect(markup).toContain('data-streamdown="inline-code"');
    expect(markup).toContain('title="Copy Code"');
    expect(markup).not.toContain('title="Download file"');
  });

  test("a resolved action recedes to its first line of plain text", () => {
    const markup = renderToStaticMarkup(<RequestAction action={action} answered />);

    expect(markup).toContain(">Run the staging migration, then reply Done:</span>");
    expect(markup).not.toContain("db:migrate");
  });
});
