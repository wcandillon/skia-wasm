/// <reference types="@webgpu/types" />
/**
 * Skia on Dawn's bindings for Node: the same module as in a browser, on a
 * GPUDevice that comes from the webgpu package instead of a page.
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

import type * as Library from "../../ts";
import type * as ModuleFile from "../../ts/skia-wasm";

import type { Pixels } from "./snapshots";

export const Root = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  ".."
);
const Lib = path.join(Root, "dist", "lib");

export interface Setup {
  sk: Library.Skia;
  device: GPUDevice;
  /** Draws on a white texture, and reads it back. */
  draw: (
    width: number,
    height: number,
    scene: (canvas: Library.Canvas) => void | Promise<void>
  ) => Promise<Pixels>;
  dispose: () => Promise<void>;
}

/** The files that are published, not the sources. */
const load = async () => {
  const { Skia } = (await import(path.join(Lib, "index.js"))) as typeof Library;
  const { default: factory } = (await import(
    path.join(Lib, "skia-wasm.js")
  )) as typeof ModuleFile;
  // The module is built for the web, where it fetches its wasm.
  const wasmBinary = fs.readFileSync(path.join(Lib, "skia-wasm.wasm"));
  return { Skia, module: () => factory({ wasmBinary }) };
};

/** Skia on the CPU: without the webgpu package, which this doesn't load. */
export const setupCPU = async () => {
  const { Skia, module } = await load();
  return Skia.initCPU({ module });
};

export const registerRoboto = (sk: Library.Skia) => {
  const file = path.join(Root, "tests", "assets", "Roboto-Regular.ttf");
  sk.registerFont(sk.typeface(fs.readFileSync(file)), "Roboto");
};

// Dawn lives as long as what create() returns. If that is collected while a
// device is in use, the process crashes.
let gpu: GPU | undefined;

export const setup = async (): Promise<Setup> => {
  const { create, globals } = await import("webgpu");
  // GPUBufferUsage and the classes, which the glue of Emscripten looks for.
  Object.assign(globalThis, globals);
  gpu = create([]);
  const adapter = await gpu.requestAdapter();
  if (!adapter) {
    throw new Error("Dawn found no GPU.");
  }
  const { vendor, architecture, description, isFallbackAdapter } = adapter.info;
  const name = [vendor, architecture, description].filter(Boolean).join(", ");
  // A software driver would not test what draws on people's screens.
  if (isFallbackAdapter) {
    throw new Error(`The pixel tests need a GPU, not ${name}.`);
  }
  process.stderr.write(`GPU: ${name}\n`);
  const device = await adapter.requestDevice();
  const errors: string[] = [];
  device.addEventListener("uncapturederror", (event) => {
    errors.push(event.error.message);
  });

  const { Skia, module } = await load();
  const sk = await Skia.init({ device, module });

  const draw: Setup["draw"] = async (width, height, scene) => {
    const texture = device.createTexture({
      size: [width, height],
      format: "rgba8unorm",
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC,
    });
    const surface = sk.surface(texture);
    surface.setClearColor(1, 1, 1, 1);
    await scene(surface.getCanvas());
    surface.flush();

    // Rows of a copy are aligned to 256 bytes.
    const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
    const buffer = device.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [
      width,
      height,
    ]);
    device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const rows = new Uint8Array(buffer.getMappedRange());
    const data = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      const row = y * bytesPerRow;
      data.set(rows.subarray(row, row + width * 4), y * width * 4);
    }
    buffer.unmap();
    buffer.destroy();
    texture.destroy();
    sk.tick();
    if (errors.length > 0) {
      throw new Error(`GPU errors:\n${errors.splice(0).join("\n")}`);
    }
    return { width, height, data };
  };

  const dispose = async () => {
    // Skia maps its upload buffers again once the GPU is done with them, and
    // logs an error if the device goes away in between.
    await device.queue.onSubmittedWorkDone();
    sk.tick();
    await device.queue.onSubmittedWorkDone();
    await new Promise((resolve) => setTimeout(resolve, 50));
    device.destroy();
  };
  return { sk, device, draw, dispose };
};
