"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");

const {
  resolveLogSource,
  startJournalStream,
  createJournalHub,
} = require("../lib/journal-stream");

test("resolveLogSource accepte seulement les clés whitelistées", () => {
  const source = resolveLogSource("servercom");
  assert.equal(source.key, "servercom");
  assert.equal(source.unit, "serverCOM.service");

  assert.equal(resolveLogSource("serverCOM.service"), null);
  assert.equal(resolveLogSource("--unit=serverCOM.service"), null);
  assert.equal(resolveLogSource("; rm -rf /"), null);
  assert.equal(resolveLogSource("unknown"), null);
});

test("startJournalStream signale sans crash l'absence de journalctl", async () => {
  const child = new EventEmitter();
  child.stdout = { setEncoding() {}, on() {} };
  child.stderr = { setEncoding() {}, on() {} };
  child.kill = () => {};
  const lines = [];

  startJournalStream(resolveLogSource("servercom"), (line) => lines.push(line), () => {}, {
    spawnImpl: () => child,
  });
  child.emit("error", Object.assign(new Error("journalctl absent"), { code: "ENOENT" }));

  assert.deepEqual(lines, ["[journalctl unavailable] journalctl absent"]);
});

test("createJournalHub partage un seul stream par source et diffuse aux abonnés", () => {
  const starts = [];
  const stopped = [];

  const hub = createJournalHub({
    maxLines: 3,
    startStream: (source, onLine, onClose) => {
      starts.push(source.key);
      return {
        stop: () => stopped.push(source.key),
        emit(line) {
          onLine(line);
        },
        close(code) {
          onClose(code);
        },
      };
    },
  });

  const receivedA = [];
  const receivedB = [];
  const unA = hub.subscribe("servercom", (line) => receivedA.push(line));
  const unB = hub.subscribe("servercom", (line) => receivedB.push(line));

  assert.deepEqual(starts, ["servercom"]);

  const stream = hub.getDebugStream("servercom");
  stream.emit("line-1");
  stream.emit("line-2");
  assert.deepEqual(receivedA, ["line-1", "line-2"]);
  assert.deepEqual(receivedB, ["line-1", "line-2"]);

  unA();
  assert.deepEqual(stopped, []);
  unB();
  assert.deepEqual(stopped, ["servercom"]);
});

test("hub rejoue un tampon borné aux nouveaux abonnés", () => {
  const hub = createJournalHub({
    maxLines: 2,
    startStream: (_source, onLine) => ({
      stop() {},
      emit: onLine,
    }),
  });

  const receivedA = [];
  const unA = hub.subscribe("companion", (line) => receivedA.push(line));
  const stream = hub.getDebugStream("companion");
  stream.emit("l1");
  stream.emit("l2");
  stream.emit("l3");
  unA();

  const replay = [];
  hub.subscribe("companion", (line) => replay.push(line));
  assert.deepEqual(replay, ["l2", "l3"]);
});
