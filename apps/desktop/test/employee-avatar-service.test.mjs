import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));

const {
  buildEmployeeAvatarPrompt,
  detectAvatarImageType,
  generateEmployeeAvatar,
  saveEmployeeAvatarBytes,
} = await import("../electron/main/services/employee-avatar-service.ts");

// Minimal valid PNG header bytes (24 bytes)
const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
]);

test("buildEmployeeAvatarPrompt incorporates user description, style, and fallback metadata", () => {
  const custom = buildEmployeeAvatarPrompt({
    prompt: "戴圆框眼镜的温柔女产品经理，暖色调光线",
    style: "illustration",
  });
  assert.ok(custom.includes("戴圆框眼镜的温柔女产品经理，暖色调光线"));
  assert.ok(custom.includes("minimalist flat vector"));
  assert.ok(custom.includes("no text"));

  const fallback = buildEmployeeAvatarPrompt({
    displayName: "陈默",
    role: "全栈工程师",
    description: "专注工程交付",
    style: "3d",
  });
  assert.ok(fallback.includes("全栈工程师"));
  assert.ok(fallback.includes("陈默"));
  assert.ok(fallback.includes("3D collectible"));
});

test("group avatars use only a bounded title as inspiration, never employee metadata", () => {
  const group = buildEmployeeAvatarPrompt({
    groupTitle: '  Ocean\n  "Lab" ', displayName: "Private name", prompt: "Private prompt", role: "Private role",
  });
  assert.match(group, /team icon/i);
  assert.ok(group.includes(JSON.stringify('Ocean "Lab"')));
  assert.doesNotMatch(group, /Private|head-and-shoulders/);
  assert.match(group, /no text/i);
  const unnamed = buildEmployeeAvatarPrompt({ groupTitle: "  " });
  assert.match(unnamed, /team icon/i);
  assert.equal(unnamed, buildEmployeeAvatarPrompt({ groupTitle: "" }));
  assert.doesNotMatch(buildEmployeeAvatarPrompt({ groupTitle: "a".repeat(80) + "extra" }), /extra/);
});

test("detectAvatarImageType and saveEmployeeAvatarBytes validate format and persist safely", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "emp-avatar-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  assert.deepEqual(detectAvatarImageType(TINY_PNG), {
    mimeType: "image/png",
    extension: "png",
  });
  assert.equal(detectAvatarImageType(new Uint8Array([1, 2, 3, 4])), null);

  let resizeCalled = false;
  const saved = await saveEmployeeAvatarBytes({
    bytes: TINY_PNG,
    employeeId: "陈默 / Engineer",
    overrideAvatarsDir: dir,
    resizeImage: (bytes, mimeType) => {
      resizeCalled = true;
      return { bytes, mimeType, extension: "png" };
    },
  });
  assert.equal(resizeCalled, true);
  assert.match(saved.avatarImage, /^[a-z0-9-]+-[a-f0-9]{8}\.png$/);
  assert.ok(saved.dataUrl.startsWith("data:image/png;base64,"));
  assert.deepEqual(new Uint8Array(readFileSync(join(dir, saved.avatarImage))), TINY_PNG);

  await assert.rejects(
    saveEmployeeAvatarBytes({
      bytes: new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
      employeeId: "bad",
      overrideAvatarsDir: dir,
    }),
    /Unsupported image format/,
  );
});

test("generateEmployeeAvatar uses signed-in StarAI studio media when no custom binding is set", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "emp-avatar-starai-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  let capturedPrompt = "";
  let capturedAspect = "";
  const result = await generateEmployeeAvatar(
    {
      employeeId: "suhe-pm",
      displayName: "苏禾",
      role: "产品总监",
      prompt: "极简扁平风格女性产品总监头像",
      style: "anime",
    },
    {
      host: {
        call: async (method) => {
          if (method === "settings.get") return {};
          throw new Error(`Unexpected RPC: ${method}`);
        },
      },
      starAi: {
        isSignedIn: async () => true,
        studioDefaults: () => ({ imageModel: "starai-image-pro" }),
        studioMedia: {
          submit: async (form) => {
            capturedPrompt = String(form.get("prompt") ?? "");
            capturedAspect = String(form.get("aspect_ratio") ?? "");
            return new Response(
              JSON.stringify({
                success: true,
                data: {
                  id: "job-1",
                  status: "completed",
                  result_urls: ["https://cdn.example/avatar.png"],
                },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          },
          get: async () => {
            throw new Error("Should not poll already completed job");
          },
          download: async () =>
            new Response(TINY_PNG, {
              status: 200,
              headers: { "content-type": "image/png" },
            }),
        },
      },
      overrideAvatarsDir: dir,
    },
  );

  assert.ok(capturedPrompt.includes("极简扁平风格女性产品总监头像"));
  assert.equal(capturedAspect, "1:1");
  assert.equal(result.modelId, "starai-image-pro");
  assert.match(result.avatarImage, /^suhe-pm-[a-f0-9]{8}\.png$/);
  assert.ok(result.dataUrl.startsWith("data:image/png;base64,"));
});

test("group generation submits one square Studio image and saves a neutral filename", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "group-avatar-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let submissions = 0;
  const result = await generateEmployeeAvatar({ groupTitle: "Ocean Lab" }, {
    overrideAvatarsDir: dir,
    host: { call: async () => ({}) },
    starAi: {
      isSignedIn: async () => true,
      studioDefaults: () => ({ imageModel: "test-icon" }),
      studioMedia: {
        submit: async (form) => {
          submissions++;
          assert.equal(form.get("model"), "test-icon");
          assert.equal(form.get("aspect_ratio"), "1:1");
          assert.match(form.get("prompt"), /team icon.*Ocean Lab/);
          return Response.json({ success: true, data: {
            id: "icon-1", status: "completed", result_urls: ["https://cdn.example/icon.png"],
          } });
        },
        download: async () => new Response(TINY_PNG, { headers: { "content-type": "image/png" } }),
      },
    },
  });
  assert.equal(submissions, 1);
  assert.match(result.avatarImage, /^group-[a-f0-9]{8}\.png$/);
  assert.deepEqual(new Uint8Array(readFileSync(join(dir, result.avatarImage))), TINY_PNG);
});

test("generateEmployeeAvatar returns actionable error when neither binding nor StarAI sign-in exists", async () => {
  await assert.rejects(
    generateEmployeeAvatar(
      { prompt: "cyberpunk architect" },
      {
        host: {
          call: async () => ({}),
        },
        starAi: {
          isSignedIn: async () => false,
          studioMedia: {
            submit: async () => new Response(),
            get: async () => new Response(),
            download: async () => new Response(),
          },
        },
      },
    ),
    (err) => err?.errorCode === "IMAGE_NOT_CONFIGURED",
  );
});
