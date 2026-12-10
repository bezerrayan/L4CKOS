import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import * as ort from "onnxruntime-web";

const MODEL_PATH = path.resolve(process.cwd(), "server/models/u2netp.onnx");
const MODEL_SIZE = 320;
const U2NET_MEAN = [0, 0, 0];
const U2NET_SCALE = 1 / 255;

let sessionPromise: Promise<ort.InferenceSession> | null = null;
let inferenceQueue = Promise.resolve();

function getSession() {
  if (!sessionPromise) {
    sessionPromise = readFile(MODEL_PATH).then(model => ort.InferenceSession.create(model, {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
    }));
    sessionPromise.catch(() => { sessionPromise = null; });
  }
  return sessionPromise;
}

async function inferMask(buffer: Buffer) {
  const input = await sharp(buffer, { animated: false })
    .rotate()
    .resize(MODEL_SIZE, MODEL_SIZE, { fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer();
  const chw = new Float32Array(3 * MODEL_SIZE * MODEL_SIZE);
  const planeSize = MODEL_SIZE * MODEL_SIZE;
  for (let pixel = 0; pixel < planeSize; pixel += 1) {
    chw[pixel] = (input[pixel * 3] - U2NET_MEAN[0]) * U2NET_SCALE;
    chw[planeSize + pixel] = (input[pixel * 3 + 1] - U2NET_MEAN[1]) * U2NET_SCALE;
    chw[planeSize * 2 + pixel] = (input[pixel * 3 + 2] - U2NET_MEAN[2]) * U2NET_SCALE;
  }

  const run = inferenceQueue.then(async () => {
    const session = await getSession();
    const result = await session.run({ [session.inputNames[0]]: new ort.Tensor("float32", chw, [1, 3, MODEL_SIZE, MODEL_SIZE]) });
    const output = result[session.outputNames[0]];
    const probabilities = output.data as Float32Array;
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (const value of probabilities) {
      if (value < min) min = value;
      if (value > max) max = value;
    }
    const span = max - min;
    if (!Number.isFinite(span) || span < 1e-6) return null;
    const normalized = Buffer.allocUnsafe(planeSize);
    for (let index = 0; index < planeSize; index += 1) {
      normalized[index] = Math.round(Math.max(0, Math.min(1, (probabilities[index] - min) / span)) * 255);
    }
    return normalized;
  });
  inferenceQueue = run.then(() => undefined, () => undefined);
  return run;
}

function median(values: number[]) {
  if (!values.length) return 0;
  values.sort((left, right) => left - right);
  const middle = Math.floor(values.length / 2);
  return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
}

/** Saliency segmentation with a softly refined alpha matte and edge decontamination. */
export async function removeProductImageBackground(buffer: Buffer) {
  const normalized = sharp(buffer, { animated: false })
    .rotate()
    .resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true })
    .ensureAlpha();
  const { data, info } = await normalized.raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  const perimeter = Math.max(1, 2 * width + 2 * Math.max(0, height - 2));
  let transparent = 0;
  for (let x = 0; x < width; x += 1) {
    if (data[(x * channels) + 3] < 16 || data[((height - 1) * width + x) * channels + 3] < 16) transparent += 1;
  }
  for (let y = 1; y < height - 1; y += 1) {
    if (data[(y * width) * channels + 3] < 16 || data[(y * width + width - 1) * channels + 3] < 16) transparent += 1;
  }
  if (transparent / perimeter > 0.72) return { buffer: await sharp(data, { raw: info }).png().toBuffer(), status: "already-transparent" as const };

  const smallMask = await inferMask(buffer);
  if (!smallMask) return { buffer: await sharp(data, { raw: info }).png().toBuffer(), status: "preserved" as const };
  const mask = await sharp(smallMask, { raw: { width: MODEL_SIZE, height: MODEL_SIZE, channels: 1 } })
    .resize(width, height, { fit: "fill", kernel: "lanczos3" })
    .greyscale()
    .raw()
    .toBuffer();

  let foregroundPixels = 0;
  let coreMaximum = 0;
  let centralPixels = 0;
  let centralConfidentPixels = 0;
  const perimeterSamples: [number[], number[], number[]] = [[], [], []];
  const borderSamples: number[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const probability = mask[index] / 255;
      if (probability > 0.5) foregroundPixels += 1;
      if (x >= width * 0.2 && x < width * 0.8 && y >= height * 0.15 && y < height * 0.85) {
        coreMaximum = Math.max(coreMaximum, probability);
      }
      if (x >= width * 0.4 && x < width * 0.6 && y >= height * 0.35 && y < height * 0.65) {
        centralPixels += 1;
        if (probability > 0.75) centralConfidentPixels += 1;
      }
      const isBorder = x < Math.max(2, Math.floor(width * 0.015)) || x >= width - Math.max(2, Math.floor(width * 0.015))
        || y < Math.max(2, Math.floor(height * 0.015)) || y >= height - Math.max(2, Math.floor(height * 0.015));
      if (isBorder && probability < 0.08 && data[index * channels + 3] > 240) borderSamples.push(index);
    }
  }
  const foregroundRatio = foregroundPixels / Math.max(1, width * height);
  const centerScore = mask[Math.floor(height / 2) * width + Math.floor(width / 2)] / 255;
  if (foregroundRatio < 0.025 || foregroundRatio > 0.94 || borderSamples.length < perimeter * 0.03 || coreMaximum < 0.7 || centerScore < 0.72 || centralConfidentPixels / Math.max(1, centralPixels) < 0.08) {
    return { buffer: await sharp(data, { raw: info }).png().toBuffer(), status: "preserved" as const };
  }

  for (const index of borderSamples) {
    for (let channel = 0; channel < 3; channel += 1) perimeterSamples[channel].push(data[index * channels + channel]);
  }
  const background = perimeterSamples.map(median);
  const backgroundSpread = Math.max(...background) - Math.min(...background);
  const pixelCount = width * height;
  if (backgroundSpread <= 24) {
    const colorBackground = new Uint8Array(pixelCount);
    const colorQueue = new Int32Array(pixelCount);
    let colorQueueStart = 0;
    let colorQueueEnd = 0;
    const enqueueColorBackground = (index: number) => {
      if (colorBackground[index]) return;
      const offset = index * channels;
      const distance = Math.max(Math.abs(data[offset] - background[0]), Math.abs(data[offset + 1] - background[1]), Math.abs(data[offset + 2] - background[2]));
      if (distance > 4) return;
      colorBackground[index] = 1;
      colorQueue[colorQueueEnd++] = index;
    };
    for (let x = 0; x < width; x += 1) {
      enqueueColorBackground(x);
      enqueueColorBackground((height - 1) * width + x);
    }
    for (let y = 1; y < height - 1; y += 1) {
      enqueueColorBackground(y * width);
      enqueueColorBackground(y * width + width - 1);
    }
    while (colorQueueStart < colorQueueEnd) {
      const index = colorQueue[colorQueueStart++];
      const x = index % width;
      const y = Math.floor(index / width);
      if (x > 0) enqueueColorBackground(index - 1);
      if (x + 1 < width) enqueueColorBackground(index + 1);
      if (y > 0) enqueueColorBackground(index - width);
      if (y + 1 < height) enqueueColorBackground(index + width);
    }
    let backdropLikeCorePixels = 0;
    let corePixelsForColorCheck = 0;
    for (let y = Math.floor(height * 0.3); y < Math.ceil(height * 0.7); y += 1) {
      for (let x = Math.floor(width * 0.35); x < Math.ceil(width * 0.65); x += 1) {
        corePixelsForColorCheck += 1;
        if (colorBackground[y * width + x]) backdropLikeCorePixels += 1;
      }
    }
    if (backdropLikeCorePixels / Math.max(1, corePixelsForColorCheck) > 0.08) {
      return { buffer: await sharp(data, { raw: info }).png().toBuffer(), status: "preserved" as const };
    }
  }

  // Treat only low-probability pixels connected to the outside as background.
  // This fills segmentation holes caused by shirt prints, seams and texture.
  const outside = new Uint8Array(pixelCount);
  const queue = new Int32Array(pixelCount);
  let queueStart = 0;
  let queueEnd = 0;
  const enqueueOutside = (index: number) => {
    if (outside[index] || mask[index] >= 46 || data[index * channels + 3] < 240) return;
    outside[index] = 1;
    queue[queueEnd++] = index;
  };
  for (let x = 0; x < width; x += 1) {
    enqueueOutside(x);
    enqueueOutside((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y += 1) {
    enqueueOutside(y * width);
    enqueueOutside(y * width + width - 1);
  }
  while (queueStart < queueEnd) {
    const index = queue[queueStart++];
    const x = index % width;
    const y = Math.floor(index / width);
    if (x > 0) enqueueOutside(index - 1);
    if (x + 1 < width) enqueueOutside(index + 1);
    if (y > 0) enqueueOutside(index - width);
    if (y + 1 < height) enqueueOutside(index + width);
  }
  const segmentedAreaRatio = (pixelCount - queueEnd) / Math.max(1, pixelCount);
  if (segmentedAreaRatio < 0.06 || segmentedAreaRatio > 0.96) {
    return { buffer: await sharp(data, { raw: info }).png().toBuffer(), status: "preserved" as const };
  }
  let corePixels = 0;
  let outsideCorePixels = 0;
  for (let y = Math.floor(height * 0.3); y < Math.ceil(height * 0.7); y += 1) {
    for (let x = Math.floor(width * 0.35); x < Math.ceil(width * 0.65); x += 1) {
      corePixels += 1;
      if (outside[y * width + x]) outsideCorePixels += 1;
    }
  }
  if (outsideCorePixels / Math.max(1, corePixels) > 0.08) {
    return { buffer: await sharp(data, { raw: info }).png().toBuffer(), status: "preserved" as const };
  }

  // Estimate the source matte only from confidently classified outer-background pixels.
  const collectLocalColor = (index: number, predicate: (candidate: number) => boolean) => {
    const x = index % width;
    const y = Math.floor(index / width);
    for (let radius = 1; radius <= 5; radius += 1) {
      const samples: [number[], number[], number[]] = [[], [], []];
      for (let dy = -radius; dy <= radius; dy += 1) {
        for (let dx = -radius; dx <= radius; dx += 1) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
          const sx = x + dx;
          const sy = y + dy;
          if (sx < 0 || sy < 0 || sx >= width || sy >= height) continue;
          const candidate = sy * width + sx;
          if (!predicate(candidate)) continue;
          const offset = candidate * channels;
          for (let channel = 0; channel < 3; channel += 1) samples[channel].push(data[offset + channel]);
        }
      }
      if (samples[0].length >= 2) return samples.map(median);
    }
    return background;
  };

  for (let index = 0; index < width * height; index += 1) {
    const probability = outside[index] ? mask[index] / 255 : 1;
    // Keep the garment and print untouched; soften only the segmentation edge.
    const t = Math.max(0, Math.min(1, (probability - 0.08) / 0.84));
    const alpha = t * t * (3 - 2 * t);
    const offset = index * channels;
    const x = index % width;
    const y = Math.floor(index / width);
    const touchesOutside = !outside[index] && ((x > 0 && outside[index - 1]) || (x + 1 < width && outside[index + 1]) || (y > 0 && outside[index - width]) || (y + 1 < height && outside[index + width]));
    let localBackground = background;
    let refinedAlpha = alpha;
    if (touchesOutside) {
      localBackground = collectLocalColor(index, candidate => outside[candidate] === 1);
      const localForeground = collectLocalColor(index, candidate => !outside[candidate] && mask[candidate] > 230);
      const fgVector = localForeground.map((value, channel) => value - localBackground[channel]);
      const colorVector = [data[offset] - localBackground[0], data[offset + 1] - localBackground[1], data[offset + 2] - localBackground[2]];
      const denominator = fgVector.reduce((sum, value) => sum + value * value, 0);
      if (denominator > 256) {
        const colorAlpha = Math.max(0, Math.min(1, colorVector.reduce((sum, value, channel) => sum + value * fgVector[channel], 0) / denominator));
        refinedAlpha = Math.min(refinedAlpha, colorAlpha);
      }
    }
    const alphaByte = Math.round(refinedAlpha * 255);
    if (alphaByte < 8) {
      data[offset + 3] = 0;
      continue;
    }
    if (alphaByte < 248) {
      const alphaRatio = alphaByte / 255;
      for (let channel = 0; channel < 3; channel += 1) {
        const foreground = (data[offset + channel] - (1 - alphaRatio) * localBackground[channel]) / alphaRatio;
        data[offset + channel] = Math.max(0, Math.min(255, Math.round(foreground)));
      }
    }
    data[offset + 3] = alphaByte;
  }
  return { buffer: await sharp(data, { raw: info }).png().toBuffer(), status: "removed" as const };
}
