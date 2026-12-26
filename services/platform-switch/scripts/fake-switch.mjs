// 本机演练用的假开关服务：每次请求都重新读配置文件，用的就是线上 Worker 的同一份代码。
// 编辑配置文件再等桌面下一次刷新（或重启开发版），就能看到界面翻转。
//
//   node scripts/fake-switch.mjs <配置文件> [端口，默认 8793]
//
// 只听 127.0.0.1，不写任何文件。

import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { handle } from "../src/index.mjs";

const [file, portArg] = process.argv.slice(2);
if (!file) {
  console.error("用法：node scripts/fake-switch.mjs <配置文件> [端口]");
  process.exit(2);
}
const port = Number(portArg ?? 8793);

createServer(async (req, res) => {
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    // 读不到文件时和线上缺变量一样：Worker 回全关。
  }
  const response = handle(new Request(`http://127.0.0.1:${port}${req.url}`, { method: req.method }), { PLATFORM_SWITCH: text });
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
  console.log(new Date().toISOString(), req.method, req.url, response.status);
}).listen(port, "127.0.0.1", () => console.log(`假开关服务：http://127.0.0.1:${port}/v1/switch，读 ${file}`));
