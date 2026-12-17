import { getSettings } from "@workspace/server/state/settings";
import { getProcessValue } from "@/shared/server/processState";
import { userEnvironment } from "@/shared/server/userEnvironment";
import { TerminalHost, type TerminalHostOptions } from "thrush/core";

type HostedTerminal = Parameters<TerminalHostOptions["spawn"]>[0];

/**
 * The server's shells, each named by the ID its client chooses. A shell no socket shows lives until
 * it has written nothing for 5 minutes, Thrush's default, so returning to the tab resumes it.
 */
export const terminalHost = getProcessValue(
  "terminal-host",
  () =>
    new TerminalHost(async (terminal) =>
      spawnShell(
        (await getSettings()).terminalShell.trim() || process.env.SHELL || "bash",
        terminal,
      ),
    ),
);

/** Starts the shell in a PTY for the terminal, or shows why it couldn't start. */
export function spawnShell(shell: string, terminal: HostedTerminal) {
  try {
    const pty = Bun.spawn([shell], {
      env: { ...userEnvironment(), TERM: "xterm-256color", COLORTERM: "truecolor" },
      terminal: {
        cols: terminal.columns,
        rows: terminal.rows,
        data: (_, bytes) => terminal.write(bytes),
      },
    });
    void pty.exited
      .catch((error) => console.error("[terminal] Shell exited with error:", error))
      .then(() => terminal.close());

    // Closing Bun's PTY hangs up the shell.
    return pty.terminal!;
  } catch (error) {
    console.error("[terminal] Unable to start shell:", error);
    const message = error instanceof Error ? error.message : String(error);
    terminal.write(
      new TextEncoder().encode(`\x1b[31mUnable to start ${shell}: ${message}\x1b[0m\r\n`),
    );
    // A shell that ended would close the pane before its user reads why, so the reason stays on
    // screen until Close, and reopening the pane tries again.
    return { write() {}, resize() {}, close() {} };
  }
}
