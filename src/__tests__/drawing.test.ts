import { afterAll, beforeAll, expect, test } from "@jest/globals";

import { registerRoboto, setup } from "./setup";
import type { Setup } from "./setup";
import { testImages } from "./setup/images";
import { scenes, SIZE } from "./setup/scenes";
import { checkSnapshot } from "./setup/snapshots";

let dawn: Setup;

beforeAll(async () => {
  dawn = await setup();
  registerRoboto(dawn.sk);
});

afterAll(() => dawn?.dispose());

test.each(Object.keys(scenes))("%s", async (name) => {
  const pixels = await dawn.draw(SIZE, SIZE, (c) => scenes[name](c, dawn.sk));
  checkSnapshot(pixels, name);
});

test("a difference is noticed", async () => {
  if (!process.env.UPDATE_SNAPSHOTS) {
    const blank = await dawn.draw(SIZE, SIZE, () => {});
    const different = () => checkSnapshot(blank, "shapes", { record: false });
    expect(different).toThrow("pixels differ");
  }
});

testImages(() => dawn.sk);
