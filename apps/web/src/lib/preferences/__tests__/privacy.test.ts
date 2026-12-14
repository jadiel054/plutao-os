import { describe, expect, it } from "vitest";
import { DEFAULT_PRIVACY, resolvePrivacy, sanitizePrivacy } from "../privacy";

describe("privacy preferences", () => {
  it("defaults to current system behavior when never saved", () => {
    expect(resolvePrivacy(null)).toEqual(DEFAULT_PRIVACY);
    expect(resolvePrivacy({})).toEqual({ memories: true, shareLinks: true });
    expect(resolvePrivacy({ privacy: "lixo" })).toEqual(DEFAULT_PRIVACY);
  });

  it("respects saved booleans and ignores garbage", () => {
    expect(resolvePrivacy({ privacy: { memories: false, shareLinks: "sim" } })).toEqual({
      memories: false,
      shareLinks: true,
    });
  });

  it("sanitize only passes known booleans (improveModel is gone)", () => {
    expect(sanitizePrivacy({ memories: false, improveModel: true, admin: true })).toEqual({
      memories: false,
    });
    expect(sanitizePrivacy(null)).toBeUndefined();
    expect(sanitizePrivacy([])).toBeUndefined();
  });
});
