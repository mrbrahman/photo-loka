// Starts the harness server inside the test process. Playwright's own
// `webServer` option first connects to the port to see if a server is already
// running; on some machines (seen in WSL) a connection to a closed loopback
// port hangs for ~2 minutes instead of being refused, which stalled every run.
// Here the port is never probed: we just listen.
import { start } from './serve.mjs';

export default async function globalSetup() {
  const server = await start();
  return async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  };
}
