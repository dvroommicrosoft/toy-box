import { createConnection, createServer, type Server } from "node:net";
import type { Plugin } from "vite";
import { listTailnetAddresses } from "../features/workspace/server/peers.ts";

/**
 * Also serves the dev server on this machine's Tailscale addresses, at the same port, when
 * `TOY_BOX_TAILNET` is set, as `scripts/restart.ts` does for 3100. Vite binds one host, and binding
 * every interface would expose Toy Box to the LAN too, so this forwards raw TCP from each Tailscale
 * address to the loopback listener: HTTP, HMR and `/socket` upgrades pass through unchanged, and
 * their IP-literal `Host` passes the origin check.
 */
export function tailnetListener(): Plugin {
  return {
    name: "toy-box:tailnet-listener",
    apply: "serve",
    configureServer(vite) {
      const http = vite.httpServer;
      if (!process.env.TOY_BOX_TAILNET || !http) return;
      const { logger } = vite.config;
      http.once("listening", async () => {
        const listening = http.address();
        if (!listening || typeof listening === "string") return;
        const target = { host: listening.address, port: listening.port };
        const addresses = await listTailnetAddresses();
        if (!addresses.length) logger.warn("Tailscale has no address here; serving loopback only.");
        const forwarders = await Promise.allSettled(
          addresses.map((host) => forward({ host, port: target.port }, target)),
        );
        forwarders.forEach((forwarder, index) => {
          const url = `http://${authority(addresses[index]!, target.port)}`;
          if (forwarder.status === "fulfilled") logger.info(`Also serving on ${url} (Tailscale)`);
          else logger.warn(`Couldn't serve on ${url}: ${forwarder.reason}`);
        });
        http.once("close", () => {
          for (const forwarder of forwarders) {
            if (forwarder.status === "fulfilled") forwarder.value.close();
          }
        });
      });
    },
  };
}

type Endpoint = { host: string; port: number };

/** Listens on `from` and pipes each connection to `to`, both ways, until either side ends it. */
export function forward(from: Endpoint, to: Endpoint): Promise<Server> {
  const server = createServer((client) => {
    const upstream = createConnection(to);
    client.pipe(upstream).pipe(client);
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(from.port, from.host, () => resolve(server));
  });
}

function authority(host: string, port: number) {
  return `${host.includes(":") ? `[${host}]` : host}:${port}`;
}
