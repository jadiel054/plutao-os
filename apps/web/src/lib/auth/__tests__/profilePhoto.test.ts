import { describe, expect, it } from "vitest";
import { needsPhotoDownscale, targetPhotoSize } from "@/lib/auth/profilePhoto";

describe("foto de perfil da galeria", () => {
  it("reduz proporcionalmente sem ampliar", () => {
    expect(targetPhotoSize(4000, 3000)).toEqual({ width: 512, height: 384 });
    expect(targetPhotoSize(200, 100)).toEqual({ width: 200, height: 100 });
    expect(targetPhotoSize(0, 0)).toEqual({ width: 512, height: 512 });
  });

  it("foto grande ou formato fora da lista passa pela redução", () => {
    expect(needsPhotoDownscale({ size: 5 * 1024 * 1024, type: "image/jpeg" })).toBe(true);
    expect(needsPhotoDownscale({ size: 100 * 1024, type: "image/jpeg" })).toBe(false);
    expect(needsPhotoDownscale({ size: 100 * 1024, type: "image/heic" })).toBe(true);
  });
});
