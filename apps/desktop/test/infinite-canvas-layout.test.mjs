import assert from "node:assert/strict";
import test from "node:test";
import { appendOrigin, placeAgentNode } from "../../../scripts/infinite-canvas/agent-layout.ts";

const card = (id, x, y, width = 340, height = 240, type = "text", metadata) =>
  ({ id, type, position: { x, y }, width, height, metadata });
const link = (fromNodeId, toNodeId) => ({ fromNodeId, toNodeId });
const centerY = node => node.position.y + node.height / 2;

test("unlinked work follows the last column without drifting when a draft resizes", () => {
  assert.deepEqual(appendOrigin([]), { x: 0, y: 0 });
  const draft = card("shot", -800, -150, 340, 240, "image");
  const result = card("shot", -697.5, -150, 135, 240, "image", { prompt: "portrait", storageKey: "a" });
  const wide = card("shot", -800, -125.625, 340, 191.25, "image", { prompt: "wide", storageKey: "b" });
  const expected = { x: -340, y: -150 };
  for (const node of [draft, result, wide]) {
    assert.deepEqual(appendOrigin([card("note", -1400, -500), node]), expected);
  }
});

test("each shot and its video share a row, even with a common reference and portrait results", () => {
  const ref = card("ref", 10, 50, 640, 360, "image", { storageKey: "ref" });
  const nodes = [ref, card("unrelated", 5000, 0)];
  function add(node, ...sources) {
    node.position = placeAgentNode(node, nodes, sources.map(source => link(source.id, node.id)));
    nodes.push(node);
    return node;
  }
  const shots = [1, 2, 3].map(i => add(card("shot" + i, 0, 0, 340, 240, "image"), ref));
  assert.equal(centerY(shots[0]), centerY(ref));
  assert.equal(shots[0].position.x, 770);
  // The first result becomes a portrait without moving its center.
  shots[0].width = 135;
  shots[0].position.x += 102.5;
  shots[0].metadata = { storageKey: "portrait", prompt: "shot" };
  const videos = shots.map(shot => add(card("clip-" + shot.id, 0, 0, 420, 236, "video"), shot, ref));
  assert.deepEqual(videos.map(centerY), shots.map(centerY));
  assert.ok(videos.every(video => video.position.x === 1230));
  assert.ok(centerY(videos[1]) - centerY(videos[0]) >= 420 + 64);
  assert.equal(centerY(videos[2]) - centerY(videos[1]), centerY(videos[1]) - centerY(videos[0]));
  const final = add(card("cut", 0, 0, 420, 236, "video"), ...videos.reverse());
  assert.equal(centerY(final), centerY(videos[1]));
  assert.ok(final.position.x > videos[0].position.x + videos[0].width);
});

test("stay outside a source group and skip blocked rows without moving the group or its neighbors", () => {
  const nodes = [
    card("group", -500, 0, 800, 500, "group"),
    card("input", -450, 0, 340, 240, "text", { groupId: "group" }),
    card("lower", 422, 700, 500, 300),
    card("occupied", 410, -50, 500, 360, "group"),
  ];
  const before = structuredClone(nodes);
  const links = [link("input", "next"), link("lower", "other")];
  assert.deepEqual(placeAgentNode(card("next", 0, 0), nodes, links), { x: 420, y: 374 });
  assert.deepEqual(placeAgentNode(card("next", 0, 0, 340, 300), nodes, links), { x: 420, y: 1064 });
  assert.deepEqual(nodes, before);
});
