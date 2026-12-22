import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WebSocketServer } from "ws";

const home = process.argv[2];
assert(home && home === process.env.HOME);
const directory = join(home, ".config", "convoy");
mkdirSync(join(home, ".config"));
mkdirSync(directory);
const heartbeat = join(home, "subscribed");
const keys = ["idle-one", "idle-two"];
const subscriptions = new Map();
const server = new WebSocketServer({ host: "127.0.0.1", port: 0, maxPayload: 65536 });
await once(server, "listening");

server.on("connection", (socket) => {
  socket.on("message", (data) => {
    const message = JSON.parse(data.toString());
    if (message.type !== "ModifyQuerySet") return;
    assert.equal(message.modifications.length, 1);
    const query = message.modifications[0];
    assert.equal(query.type, "Add");
    assert.equal(query.udfPath, "cli/threads:listActiveForUser");
    const key = query.args[0].apiKey;
    assert(keys.includes(key) && !subscriptions.has(key));
    const version = { identity: 0, ts: "AAAAAAAAAAA=" };
    socket.send(
      JSON.stringify({
        type: "Transition",
        startVersion: { ...version, querySet: message.baseVersion },
        endVersion: { ...version, querySet: message.newVersion },
        modifications: [{ type: "QueryUpdated", queryId: query.queryId, value: [], logLines: [], journal: null }],
      })
    );
    subscriptions.set(key, socket);
    socket.once("close", () => {
      subscriptions.delete(key);
      rmSync(heartbeat, { force: true });
    });
  });
});

setInterval(() => {
  for (const socket of subscriptions.values()) socket.send(JSON.stringify({ type: "Ping" }));
  if (subscriptions.size === keys.length) writeFileSync(heartbeat, "");
}, 5000);

const profiles = keys.map((key) =>
  [
    `[profiles.${key}]`,
    `name = "${key}"`,
    `url = "http://127.0.0.1:${server.address().port}"`,
    `api_key = "${key}"`,
    `project_id = "${key}"`,
    "paths = []",
  ].join("\n")
);
writeFileSync(join(directory, "config.tmp"), profiles.join("\n"));
renameSync(join(directory, "config.tmp"), join(directory, "config.toml"));
