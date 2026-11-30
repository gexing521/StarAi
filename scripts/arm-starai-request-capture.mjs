import { randomUUID } from "node:crypto";
import { link, mkdir, realpath, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: { model: { type: "string" }, "data-dir": { type: "string" }, session: { type: "string" }, minutes: { type: "string", default: "60" } },
});
const { model, session, "data-dir": dataDir } = values;
const minutes = Number(values.minutes);
if (!dataDir || !model || !/^[a-z0-9][a-z0-9._:/-]{0,127}$/i.test(model)
    || (session !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(session))
    || !Number.isInteger(minutes) || minutes < 1 || minutes > 60) {
  throw new Error("Expected --data-dir <profile> --model <model> [--session <uuid>] [--minutes 1..60]");
}
const profile = await realpath(dataDir);
const parent = join(profile, "diagnostics");
const directory = join(parent, "starai-requests");
for (const dir of [parent, directory]) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (await realpath(dir) !== dir) throw new Error("The diagnostic directory must not be redirected");
}
const expiresAt = Date.now() + minutes * 60_000;
const temporary = join(directory, `.${randomUUID()}.new`);
await writeFile(temporary, JSON.stringify({ model, sessionId: session, expiresAt }), { flag: "wx", mode: 0o600 });
try {
  // Publish a complete marker without replacing an existing user's capture request.
  await link(temporary, join(directory, "arm.json"));
} finally {
  await unlink(temporary);
}
console.log(`Armed the next StarAI launch for ${model} until ${new Date(expiresAt).toISOString()}. Check the new run's ready.json for the active PID.`);
