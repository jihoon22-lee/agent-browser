import { once } from "node:events";

// Windows can give a browser fixture a low ephemeral port (observed on 6667).
// Keep loopback listeners out of the restricted ranges without changing Chrome's settings.
const restricted = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6697, 10080]);
export const browserPort = port => Number.isInteger(port) && port >= 1024 && port <= 65535 && !restricted.has(port);

export async function listenLocal(server, requested = 0) {
  if (requested !== 0 && !browserPort(requested)) throw Error("Invalid or restricted browser fixture port");
  for (let attempt = 0; attempt < 32; attempt++) {
    server.listen(requested, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address();
    if (browserPort(port)) return port;
    await new Promise(resolve => server.close(resolve));
  }
  throw Error("Could not get a browser-compatible loopback port");
}
