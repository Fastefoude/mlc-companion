"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createCompanionVariableReader } = require("../lib/companion-variable-reader");

test("lit une variable Companion custom déclarée sur le loopback et normalise son type", async () => {
  const requestedUrls = [];
  const reader = createCompanionVariableReader({
    fetchFn: async (url) => {
      requestedUrls.push(url);
      return new Response("true", { status: 200 });
    },
  });

  const report = await reader.read([
    {
      key: "videoproj.on",
      source: "companion-custom",
      variableId: "Projecteur / On",
      type: "boolean",
    },
  ]);

  assert.deepEqual(requestedUrls, [
    "http://127.0.0.1:8000/api/custom-variable/Projecteur%20%2F%20On/value",
  ]);
  assert.deepEqual(report, {
    variables: { "videoproj.on": true },
    errors: [],
  });
});

test("n'invente pas une valeur lorsque la variable Companion déclarée est incompatible", async () => {
  const reader = createCompanionVariableReader({
    fetchFn: async () => new Response("allumé", { status: 200 }),
  });

  const report = await reader.read([
    {
      key: "videoproj.on",
      source: "companion-custom",
      variableId: "Projecteur On",
      type: "boolean",
    },
  ]);

  assert.deepEqual(report, {
    variables: {},
    errors: [{ key: "videoproj.on", code: "type_incompatible" }],
  });
});

test("lit une variable déclarée d'un module Companion sans URL libre", async () => {
  const requestedUrls = [];
  const reader = createCompanionVariableReader({
    fetchFn: async (url) => {
      requestedUrls.push(url);
      return new Response("421", { status: 200 });
    },
  });

  const report = await reader.read([
    {
      key: "videoproj.lamp_hours",
      source: "companion-variable",
      connectionLabel: "Projecteur Salle A",
      variableId: "lamp_hours",
      type: "number",
    },
  ]);

  assert.deepEqual(requestedUrls, [
    "http://127.0.0.1:8000/api/variable/Projecteur%20Salle%20A/lamp_hours/value",
  ]);
  assert.deepEqual(report, {
    variables: { "videoproj.lamp_hours": 421 },
    errors: [],
  });
});
