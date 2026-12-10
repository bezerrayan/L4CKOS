import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { buildProductImageVariants } from "./upload";

describe("product upload image variants", () => {
  it("keeps a panoramic product image whole in every generated variant", async () => {
    const blueBase = sharp({
      create: {
        width: 1600,
        height: 800,
        channels: 4,
        background: { r: 25, g: 40, b: 90, alpha: 1 },
      },
    });
    const [leftEdge, rightEdge] = await Promise.all([
      sharp({ create: { width: 40, height: 800, channels: 4, background: { r: 230, g: 40, b: 40, alpha: 1 } } }).png().toBuffer(),
      sharp({ create: { width: 40, height: 800, channels: 4, background: { r: 40, g: 210, b: 80, alpha: 1 } } }).png().toBuffer(),
    ]);
    const source = await blueBase
      .composite([
        { input: leftEdge, left: 0, top: 0 },
        { input: rightEdge, left: 1560, top: 0 },
      ])
      .png()
      .toBuffer();

    const variants = await buildProductImageVariants(source);
    const [thumbnail, detail, banner] = await Promise.all([
      sharp(variants.thumbnail).metadata(),
      sharp(variants.detail).metadata(),
      sharp(variants.banner).metadata(),
    ]);

    expect(thumbnail).toMatchObject({ width: 800, height: 1000, format: "webp" });
    expect(detail).toMatchObject({ width: 1200, height: 1500, format: "webp" });
    expect(banner).toMatchObject({ width: 1600, height: 900, format: "webp" });

    // As faixas coloridas nas bordas confirmam que os dois lados da foto continuam presentes.
    const { data, info } = await sharp(variants.thumbnail).raw().toBuffer({ resolveWithObject: true });
    const pixelAt = (x: number, y: number) => data.slice((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3);
    const leftPixel = pixelAt(5, 500);
    const rightPixel = pixelAt(795, 500);
    expect(leftPixel[0]).toBeGreaterThan(160);
    expect(leftPixel[1]).toBeLessThan(100);
    expect(rightPixel[0]).toBeLessThan(100);
    expect(rightPixel[1]).toBeGreaterThan(140);
  });

  it("preserves transparency around a cutout product in every generated variant", async () => {
    const transparentSource = await sharp({
      create: {
        width: 500,
        height: 700,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .composite([
        {
          input: await sharp({
            create: {
              width: 260,
              height: 520,
              channels: 4,
              background: { r: 15, g: 30, b: 75, alpha: 1 },
            },
          }).png().toBuffer(),
          left: 120,
          top: 90,
        },
      ])
      .png()
      .toBuffer();

    const variants = await buildProductImageVariants(transparentSource);

    for (const variant of Object.values(variants)) {
      const { data, info } = await sharp(variant).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      expect(info.channels).toBe(4);
      expect(data[3]).toBe(0);

      const centerAlphaIndex = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels + 3;
      expect(data[centerAlphaIndex]).toBe(255);
    }
  });

  it("removes a baked checkerboard background from product uploads", async () => {
    const squareSize = 20;
    const width = 400;
    const height = 500;
    const checkerboard = Buffer.alloc(width * height * 4);

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const offset = (y * width + x) * 4;
        const channel = (Math.floor(x / squareSize) + Math.floor(y / squareSize)) % 2 === 0 ? 238 : 255;
        checkerboard[offset] = channel;
        checkerboard[offset + 1] = channel;
        checkerboard[offset + 2] = channel;
        checkerboard[offset + 3] = 255;
      }
    }

    const productShape = await sharp({
      create: {
        width: 220,
        height: 360,
        channels: 4,
        background: { r: 12, g: 28, b: 70, alpha: 1 },
      },
    }).png().toBuffer();

    const source = await sharp(checkerboard, { raw: { width, height, channels: 4 } })
      .composite([{ input: productShape, left: 90, top: 70 }])
      .png()
      .toBuffer();

    const variants = await buildProductImageVariants(source, { removeNeutralBackground: true });
    const { data, info } = await sharp(variants.detail).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

    expect(data[3]).toBe(0);
    const centerAlphaIndex = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels + 3;
    expect(data[centerAlphaIndex]).toBe(255);
  });

  it("removes a gray studio background without cutting out a white garment", async () => {
    const width = 400;
    const height = 500;
    const source = await sharp({
      create: { width, height, channels: 3, background: { r: 210, g: 210, b: 210 } },
    }).composite([
      {
        input: await sharp({
          create: { width: 220, height: 360, channels: 3, background: { r: 246, g: 246, b: 246 } },
        }).png().toBuffer(),
        left: 90,
        top: 70,
      },
    ]).jpeg().toBuffer();

    const variants = await buildProductImageVariants(source, { removeNeutralBackground: true });
    const { data, info } = await sharp(variants.detail).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const centerOffset = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels;
    const cornerOffset = (0 * info.width + 5) * info.channels;

    expect(data[centerOffset + 3]).toBe(255);
    expect(data[cornerOffset + 3]).toBe(0);
  });

  it("removes a smooth gray gradient without cutting into a white garment", async () => {
    const width = 400;
    const height = 500;
    const background = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const nx = x / (width - 1) * 2 - 1;
        const ny = y / (height - 1) * 2 - 1;
        const gray = Math.round(170 + 20 * nx * nx + 10 * ny * ny);
        const offset = (y * width + x) * 3;
        background[offset] = gray;
        background[offset + 1] = gray;
        background[offset + 2] = gray;
      }
    }
    const source = await sharp(background, { raw: { width, height, channels: 3 } }).composite([
      {
        input: await sharp({
          create: { width: 220, height: 360, channels: 3, background: { r: 246, g: 246, b: 246 } },
        }).png().toBuffer(),
        left: 90,
        top: 70,
      },
    ]).jpeg().toBuffer();

    const variants = await buildProductImageVariants(source, { removeNeutralBackground: true });
    const { data, info } = await sharp(variants.detail).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const centerOffset = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels;
    const cornerOffset = (5 * info.width + 5) * info.channels;

    expect(data[centerOffset + 3]).toBe(255);
    expect(data[cornerOffset + 3]).toBe(0);
  });

  it("preserves an entire image when a gray background mask reaches the garment core", async () => {
    const width = 400;
    const height = 500;
    const pixels = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const offset = (y * width + x) * 3;
        const garment = x >= 90 && x < 310 && y >= 70 && y < 430;
        const shadeLikeBackdrop = garment && x >= 145 && x < 275 && y >= 200 && y < 330;
        const value = shadeLikeBackdrop ? 210 : garment ? 246 : 210;
        pixels[offset] = value;
        pixels[offset + 1] = value;
        pixels[offset + 2] = value;
      }
    }
    for (let x = 0; x < 145; x += 1) {
      const offset = (260 * width + x) * 3;
      pixels[offset] = 210;
      pixels[offset + 1] = 210;
      pixels[offset + 2] = 210;
    }
    const source = await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer();

    const variants = await buildProductImageVariants(source, { removeNeutralBackground: true });
    const { data, info } = await sharp(variants.detail).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const centerOffset = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels;
    const cornerOffset = (5 * info.width + 5) * info.channels;

    expect(data[centerOffset + 3]).toBe(255);
    expect(data[cornerOffset + 3]).toBe(255);
  });

  it("preserves neutral images when border evidence is ambiguous", async () => {
    const width = 400;
    const height = 500;
    const source = await sharp({
      create: { width, height, channels: 3, background: { r: 210, g: 210, b: 210 } },
    }).composite([
      {
        input: await sharp({
          create: { width: 400, height: 200, channels: 3, background: { r: 30, g: 30, b: 30 } },
        }).png().toBuffer(),
        left: 0,
        top: 150,
      },
    ]).jpeg().toBuffer();

    const variants = await buildProductImageVariants(source, { removeNeutralBackground: true });
    const { data, info } = await sharp(variants.detail).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const bottomOffset = ((info.height - 5) * info.width + Math.floor(info.width / 2)) * info.channels;

    expect(data[bottomOffset + 3]).toBe(255);
  });
});
