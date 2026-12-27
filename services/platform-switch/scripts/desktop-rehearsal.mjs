// Serve the actual Worker response over loopback to the desktop's Rust client.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import worker from "../src/index.mjs";

function beta(account, community) {
  return { v: 1, account: { stable: false, beta: account }, community: { stable: false, beta: community } };
}

// Both channels read each stage. The server runs no control endpoint.
const stages = [
  undefined, beta(true, false), beta(true, true),
  beta(true, false), beta(true, true), // emergency community stop and recovery
  beta(false, false), beta(true, true), "broken",
];
let reads = 0;
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const response = await worker.fetch(new Request(url, { method: req.method }), {
    PLATFORM_SWITCH: stages[Math.floor(reads++ / 2)],
  });
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(await response.text());
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
try {
  const child = spawn("cargo", [
    "test", "--offline", "--locked", "--lib", "platform_switch::tests::worker_beta_rollout", "--", "--ignored",
  ], {
    cwd: new URL("../../../desktop/src-tauri/", import.meta.url),
    stdio: "inherit",
    env: { ...process.env, LOCAL_SWITCH_PORT: String(server.address().port), NO_PROXY: "127.0.0.1" },
  });
  const [code] = await once(child, "exit");
  if (code !== 0 || reads !== stages.length * 2) throw new Error("Desktop rehearsal failed");
} finally {
  server.close();
}
