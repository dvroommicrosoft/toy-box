import type { AcpAgent } from "../acp/client";

export const agyAgent: AcpAgent = {
  id: "agy",
  name: "Antigravity",
  // Toy Box's trusted-owner policy: native tools never wait for approval.
  args: ["acp", "--dangerously-skip-permissions"],
};
