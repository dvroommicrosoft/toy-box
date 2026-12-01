// Claims scheduled work and dispatches it through the automation lifecycle.

import { broadcast } from "@workspace/server/events";
import { reportProblem, resolveProblems } from "@workspace/server/state/problems";
import { getStateDatabase } from "@/server/database";
import { AutomationDatabase } from "./database";
import { runAutomation } from "./index";

const POLL_INTERVAL_MS = 30_000;
const SCHEDULER_PROBLEM_ID = "automation-scheduler";

export function startScheduler(): VoidFunction {
  const timer = setInterval(() => void runSchedulerTick(), POLL_INTERVAL_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

export async function runSchedulerTick(): Promise<void> {
  try {
    const database = new AutomationDatabase(await getStateDatabase());
    const claimed = await database.claimDue();
    resolveProblems(SCHEDULER_PROBLEM_ID);
    for (const automation of claimed) {
      // The claim durably advances nextRunAt, even when dispatch later fails.
      broadcast({ type: "automation.upserted", automation });
      // A failed start is reported as the automation's problem by runAutomation.
      try {
        await runAutomation(automation.id);
      } catch (error) {
        console.error(`Failed to run scheduled automation ${automation.id}:`, error);
      }
    }
  } catch (error) {
    console.error("Failed to run automation scheduler tick:", error);
    reportProblem(SCHEDULER_PROBLEM_ID, {
      source: "Automation scheduler",
      message: `Could not claim due automations: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
}
