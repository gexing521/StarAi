"use strict";

const { fields, fail } = require("./model.js");
const { agentTools } = require("../manifest.json").contributes;

// Narrow schemas keep providers that require every field from inventing
// unrelated journal and edit arguments. The service still owns all policy.
function userArgs(action, key, args) {
  fields(args, [key]);
  if (typeof args[key] !== "string") fail("INVALID_INPUT", `Supply only ${key} as text.`);
  return { action, scope: "user", [key]: args[key] };
}

const inputs = {
  memory: (args) => args,
  propose_user_memory: (args) => userArgs("save", "content", args),
  recall_user_memory: (args) => userArgs("recall", "query", args),
};

function memoryTools(service) {
  return agentTools.filter(({ name }) => Object.hasOwn(inputs, name)).map((tool) => ({
    ...tool,
    execute: (args, ctx) => service.execute(inputs[tool.name](args), ctx),
  }));
}

module.exports = { memoryTools };
