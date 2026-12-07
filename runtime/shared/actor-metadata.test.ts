import { describe, expect, it } from "vitest";
import { sanitizeActorMetadata } from "./actor-metadata";
describe("可信签发元数据", () => {
  it("validates actor metadata against a stable allowlist", () => {
    expect(sanitizeActorMetadata({ framework: "browser-use", modelName: "model-x", topology: "reactive_single" })).toEqual({
      ok: true,
      value: { framework: "browser-use", modelName: "model-x", topology: "reactive_single" },
    });
    expect(sanitizeActorMetadata({ password: "no" }).ok).toBe(false);
    expect(sanitizeActorMetadata("invalid").ok).toBe(false);
  });

});
