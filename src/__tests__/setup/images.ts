import { expect, test } from "@jest/globals";

import type { Canvas, Skia } from "../../ts";

/** What images do on both backends. */
export const testImages = (getSkia: () => Skia) => {
  const draw = async (size: number, scene: (canvas: Canvas) => void) => {
    using surface = getSkia().offscreenSurface(size, size);
    const canvas = surface.getCanvas();
    canvas.clear("white");
    scene(canvas);
    surface.flush();
    using image = surface.snapshot();
    return Array.from(await image.readPixels());
  };

  test("an image of pixels gives them back", async () => {
    // Two rows, which differ: none is flipped or padded.
    const pixels = new Uint8Array([
      ...[255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255],
      ...[255, 255, 0, 255, 0, 0, 0, 0, 255, 255, 255, 255],
    ]);
    using image = getSkia().imageFromPixels(pixels, 3, 2);
    expect([image.width, image.height]).toEqual([3, 2]);
    expect(await image.readPixels()).toEqual(pixels);
  });

  test.each([
    // Half red over white, said in two ways, and the alpha left out.
    ["unpremultiplied", [255, 0, 0, 128], [255, 127, 127, 255]],
    ["premultiplied", [128, 0, 0, 128], [255, 127, 127, 255]],
    ["opaque", [255, 0, 0, 128], [255, 0, 0, 255]],
  ] as const)("draws %s pixels", async (alpha, pixel, expected) => {
    const sk = getSkia();
    using image = sk.imageFromPixels(new Uint8Array(pixel), 1, 1, { alpha });
    const drawn = await draw(1, (c) => c.drawImage(image, 0, 0));
    drawn.forEach((value, i) => {
      expect(Math.abs(value - expected[i])).toBeLessThanOrEqual(1);
    });
  });

  test("the size of an image has to match its pixels", () => {
    const sk = getSkia();
    const pixels = new Uint8Array(16);
    expect(() => sk.imageFromPixels(pixels, 3, 2)).toThrow("needs 24 bytes");
    expect(() => sk.imageFromPixels(pixels, -2, -2)).toThrow(RangeError);
  });

  test("mipmaps average what is drawn smaller", async () => {
    const sk = getSkia();
    const size = 256;
    // A white column out of four.
    const pixels = new Uint8Array(size * size * 4).fill(255);
    for (let i = 0; i < size * size; i++) {
      if (i % 4 !== 0) {
        pixels.fill(0, i * 4, i * 4 + 3);
      }
    }
    using image = sk.imageFromPixels(pixels, size, size, { alpha: "opaque" });
    using mipmapped = image.withMipmaps();
    expect([mipmapped.width, mipmapped.height]).toEqual([size, size]);
    const options = { sampling: "mipmap" } as const;
    const drawn = await draw(16, (c) =>
      c.drawImage(mipmapped, 0, 0, 16, 16, options)
    );
    for (let i = 0; i < drawn.length; i += 4) {
      expect(Math.abs(drawn[i] - 64)).toBeLessThanOrEqual(3);
    }
    // Of a surface too.
    using surface = sk.offscreenSurface(size, size);
    surface.getCanvas().drawImage(image, 0, 0);
    surface.flush();
    using snapshot = surface.snapshot();
    using smooth = snapshot.withMipmaps();
    const again = await draw(16, (c) =>
      c.drawImage(smooth, 0, 0, 16, 16, options)
    );
    expect(Math.abs(again[0] - 64)).toBeLessThanOrEqual(3);

    // The GPU doesn't make those that are missing.
    const aliased = await draw(16, (c) =>
      c.drawImage(image, 0, 0, 16, 16, options)
    );
    if (sk.backend === "webgpu") {
      expect(Math.abs(aliased[0] - 64)).toBeGreaterThan(30);
    }
  });
};
