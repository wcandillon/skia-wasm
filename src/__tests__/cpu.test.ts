import { beforeAll, expect, test } from "@jest/globals";
import { PNG } from "pngjs";

import type { Canvas, Skia } from "../ts";

import { registerRoboto, setupCPU } from "./setup";
import { testImages } from "./setup/images";
import { scenes, SIZE } from "./setup/scenes";
import { checkSnapshot } from "./setup/snapshots";

let sk: Skia;

beforeAll(async () => {
  sk = await setupCPU();
  registerRoboto(sk);
});

const draw = async (scene: (canvas: Canvas) => void | Promise<void>) => {
  using surface = sk.offscreenSurface(SIZE, SIZE);
  const canvas = surface.getCanvas();
  canvas.clear("white");
  await scene(canvas);
  surface.flush();
  using image = surface.snapshot();
  return { width: SIZE, height: SIZE, data: await image.readPixels() };
};

test("there is no WebGPU here", () => {
  expect("GPUBufferUsage" in globalThis).toBe(false);
  expect(sk.backend).toBe("cpu");
  expect(sk.tick()).toBe(false);
});

test.each(Object.keys(scenes))("%s", async (name) => {
  const pixels = await draw((c) => scenes[name](c, sk));
  // The same wasm draws the same pixels on every machine.
  checkSnapshot(pixels, `cpu/${name}`, { threshold: 0, maxDifferent: 0 });
});

// Not Graphite: the edges differ, the drawing does not.
test.each(Object.keys(scenes))("%s is close to Graphite", async (name) => {
  if (!process.env.UPDATE_SNAPSHOTS) {
    const pixels = await draw((c) => scenes[name](c, sk));
    checkSnapshot(pixels, name, { maxDifferent: 0.03, record: false });
  }
});

test("a snapshot keeps what the surface held, and draws", async () => {
  using surface = sk.offscreenSurface(8, 8, { pixelRatio: 2 });
  const canvas = surface.getCanvas();
  canvas.clear("red");
  using red = surface.snapshot();
  canvas.clear("blue");
  expect([red.width, red.height]).toEqual([16, 16]);
  expect(Array.from((await red.readPixels()).slice(0, 4))).toEqual([
    255, 0, 0, 255,
  ]);
  canvas.drawImage(red, 0, 0);
  using drawn = surface.snapshot();
  expect(Array.from((await drawn.readPixels()).slice(0, 4))).toEqual([
    255, 0, 0, 255,
  ]);
});

test("encodes", async () => {
  using surface = sk.offscreenSurface(16, 16);
  surface.getCanvas().clear("lime");
  using image = surface.snapshot();
  const png = PNG.sync.read(Buffer.from(await image.encode("png")));
  expect([png.width, png.height]).toEqual([16, 16]);
  expect(Array.from(png.data.subarray(0, 4))).toEqual([0, 255, 0, 255]);
});

test("refuses a file that is not an image", async () => {
  await expect(sk.image(new Uint8Array([1, 2, 3]))).rejects.toThrow(
    "could not be decoded"
  );
});

test("what belongs to a GPUDevice throws", () => {
  const texture = { width: 8, height: 8 } as GPUTexture;
  expect(() => sk.device).toThrow("without a GPUDevice");
  expect(() => sk.surface(texture)).toThrow("without a GPUDevice");
  expect(() => sk.texture(texture)).toThrow("without a GPUDevice");
});

testImages(() => sk);
