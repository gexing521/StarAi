import { expect, it } from "vitest";
import { imageGenerationItems, parseImageResolution } from "./image-generation.js";

it("normalizes image tiers per item and does not infer a paid option from artwork text", () => {
  const items = imageGenerationItems({ items: [
    { prompt: "Landscape", count: 2, resolution: " 4k ", aspectRatio: "16:9" },
    { prompt: "Sign spelling 4K", resolution: null },
    { prompt: "Small", resolution: "1k" },
    { prompt: "Standard", resolution: "2K" },
  ] });
  expect(items.map(({ resolution }) => resolution)).toEqual(["4K", "4K", undefined, "1K", "2K"]);
  expect(items[1]?.aspectRatio).toBe("16:9");
  expect(items[2]).toEqual({ prompt: "Sign spelling 4K" });
  expect(parseImageResolution("")).toBeUndefined();
});

it.each(["8K", "2160p", "4K extra", 4096, ["4K"], false])("rejects an invalid image tier %j before dispatch", resolution => {
  expect(() => imageGenerationItems({ items: [{ prompt: "one" }, { prompt: "two", resolution }] }))
    .toThrow(expect.objectContaining({ errorCode: "INVALID_ARGUMENT" }));
});
