import { Request, Router } from "express";
import multer from "multer";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import sharp from "sharp";
import { storagePut } from "../storage";
import { AuthenticatedRequest, requireAdminUser } from "../_core/httpAuth";
import { buildApiErrorResponse } from "../_core/appErrors";
import { securityLog } from "../_core/security";
import { ENV } from "../_core/env";
import { getProductImageStorageDirectory, writeProductImageBatch } from "../productImageStorage";
import { removeProductImageBackground } from "../productBackgroundRemoval";

const router = Router();
const MAX_UPLOAD_SIZE_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/svg+xml",
]);
const ALLOWED_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".svg"]);
const PRODUCT_IMAGE_BACKGROUND = { r: 0, g: 0, b: 0, alpha: 0 };
const PRODUCT_IMAGE_VARIANTS = {
  thumbnail: { width: 800, height: 1000, suffix: "thumb" },
  detail: { width: 1200, height: 1500, suffix: "detail" },
  banner: { width: 1600, height: 900, suffix: "banner" },
} as const;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_UPLOAD_SIZE_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, callback) => {
    const extension = path.extname(file.originalname || "").toLowerCase();
    const mimeAllowed = ALLOWED_MIME_TYPES.has(file.mimetype);
    const extensionAllowed = ALLOWED_EXTENSIONS.has(extension);

    if (!mimeAllowed || !extensionAllowed) {
      callback(new Error("Tipo de arquivo não permitido"));
      return;
    }

    callback(null, true);
  },
});

function sanitizeExtension(fileName: string) {
  const extension = path.extname(fileName || "").toLowerCase();
  return ALLOWED_EXTENSIONS.has(extension) ? extension : ".bin";
}

type ProductImageVariantOptions = {
  removeNeutralBackground?: boolean;
};
type ProductImageBackgroundProcessing = "removed" | "already-transparent" | "preserved" | "not-requested";

function solveLinearSystem(matrix: number[][], vector: number[]) {
  const size = vector.length;
  const rows = matrix.map((row, index) => [...row, vector[index]]);
  for (let column = 0; column < size; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < size; row += 1) {
      if (Math.abs(rows[row][column]) > Math.abs(rows[pivot][column])) pivot = row;
    }
    if (Math.abs(rows[pivot][column]) < 1e-8) return null;
    [rows[column], rows[pivot]] = [rows[pivot], rows[column]];
    const divisor = rows[column][column];
    for (let value = column; value <= size; value += 1) rows[column][value] /= divisor;
    for (let row = 0; row < size; row += 1) {
      if (row === column) continue;
      const factor = rows[row][column];
      for (let value = column; value <= size; value += 1) rows[row][value] -= factor * rows[column][value];
    }
  }
  return rows.map(row => row[size]);
}

async function normalizeProductImage(buffer: Buffer, removeNeutralBackground: boolean) {
  if (removeNeutralBackground) {
    const segmented = await removeProductImageBackground(buffer);
    if (segmented.status !== "preserved") {
      return { buffer: segmented.buffer, backgroundProcessing: segmented.status };
    }
  }

  const normalized = sharp(buffer, { animated: false })
    .rotate()
    .resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true })
    .ensureAlpha();

  if (!removeNeutralBackground) {
    return { buffer: await normalized.png().toBuffer(), backgroundProcessing: "not-requested" as const };
  }

  const { data, info } = await normalized.raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  const pixelCount = width * height;

  const pixelChannels = (pixelIndex: number) => {
    const offset = pixelIndex * channels;
    return [data[offset], data[offset + 1], data[offset + 2], data[offset + 3]] as const;
  };

  const perimeter: number[] = [];
  for (let x = 0; x < width; x += 1) {
    perimeter.push(x, (height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y += 1) {
    perimeter.push(y * width, y * width + width - 1);
  }

  let transparentPerimeterPixels = 0;
  for (const pixelIndex of perimeter) {
    if (pixelChannels(pixelIndex)[3] < 240) transparentPerimeterPixels += 1;
  }
  const unchanged = async (backgroundProcessing: ProductImageBackgroundProcessing) => ({
    buffer: await sharp(data, { raw: info }).png().toBuffer(),
    backgroundProcessing,
  });
  if (transparentPerimeterPixels / Math.max(1, perimeter.length) >= 0.72) return unchanged("already-transparent");

  const edgeSamples: Array<{ x: number; y: number; red: number; green: number; blue: number }> = [];
  for (const pixelIndex of perimeter) {
    const [red, green, blue, alpha] = pixelChannels(pixelIndex);
    const spread = Math.max(red, green, blue) - Math.min(red, green, blue);
    if (alpha >= 240 && spread <= 32) {
      edgeSamples.push({ x: pixelIndex % width, y: Math.floor(pixelIndex / width), red, green, blue });
    }
  }

  // Only remove a neutral matte when it dominates the image border. Ambiguous
  // edges are preserved so pale garments are never mistaken for the backdrop.
  if (edgeSamples.length / Math.max(1, perimeter.length) < 0.72) {
    return unchanged("preserved");
  }

  const featureCount = 6;
  const featuresAt = (x: number, y: number) => {
    const normalizedX = (x / Math.max(1, width - 1)) * 2 - 1;
    const normalizedY = (y / Math.max(1, height - 1)) * 2 - 1;
    return [1, normalizedX, normalizedY, normalizedX * normalizedX, normalizedX * normalizedY, normalizedY * normalizedY];
  };
  const normalMatrix = Array.from({ length: featureCount }, () => Array(featureCount).fill(0));
  const rightSides = Array.from({ length: 3 }, () => Array(featureCount).fill(0));
  for (const sample of edgeSamples) {
    const features = featuresAt(sample.x, sample.y);
    const colors = [sample.red, sample.green, sample.blue];
    for (let row = 0; row < featureCount; row += 1) {
      for (let column = 0; column < featureCount; column += 1) {
        normalMatrix[row][column] += features[row] * features[column];
      }
      for (let channel = 0; channel < 3; channel += 1) {
        rightSides[channel][row] += features[row] * colors[channel];
      }
    }
  }
  const background = rightSides.map(rightSide => solveLinearSystem(normalMatrix, rightSide));
  if (background.some(channel => !channel)) return unchanged("preserved");
  const coefficients = background as number[][];
  const backgroundDistanceAt = (x: number, y: number, red: number, green: number, blue: number) => {
    const normalizedX = (x / Math.max(1, width - 1)) * 2 - 1;
    const normalizedY = (y / Math.max(1, height - 1)) * 2 - 1;
    const xx = normalizedX * normalizedX;
    const xy = normalizedX * normalizedY;
    const yy = normalizedY * normalizedY;
    const expectedRed = coefficients[0][0] + coefficients[0][1] * normalizedX + coefficients[0][2] * normalizedY + coefficients[0][3] * xx + coefficients[0][4] * xy + coefficients[0][5] * yy;
    const expectedGreen = coefficients[1][0] + coefficients[1][1] * normalizedX + coefficients[1][2] * normalizedY + coefficients[1][3] * xx + coefficients[1][4] * xy + coefficients[1][5] * yy;
    const expectedBlue = coefficients[2][0] + coefficients[2][1] * normalizedX + coefficients[2][2] * normalizedY + coefficients[2][3] * xx + coefficients[2][4] * xy + coefficients[2][5] * yy;
    return Math.max(Math.abs(red - expectedRed), Math.abs(green - expectedGreen), Math.abs(blue - expectedBlue));
  };
  const edgeDistances = edgeSamples.map(sample => backgroundDistanceAt(sample.x, sample.y, sample.red, sample.green, sample.blue))
    .sort((left, right) => left - right);
  const edgeVariation = edgeDistances[Math.floor(edgeDistances.length * 0.95)] ?? 0;
  if (edgeVariation > 24) return unchanged("preserved");

  // A narrow tolerance handles flat and smoothly shaded studio backgrounds
  // while keeping similarly light fabric opaque.
  const tolerance = Math.min(12, Math.max(4, edgeVariation + 2));
  const isBackgroundCandidate = (pixelIndex: number) => {
    const offset = pixelIndex * channels;
    const red = data[offset];
    const green = data[offset + 1];
    const blue = data[offset + 2];
    const alpha = data[offset + 3];
    const spread = Math.max(red, green, blue) - Math.min(red, green, blue);
    if (alpha === 0 || spread > 36) return false;
    return backgroundDistanceAt(pixelIndex % width, Math.floor(pixelIndex / width), red, green, blue) <= tolerance;
  };

  const visited = new Uint8Array(pixelCount);
  const queue = new Int32Array(pixelCount);
  let queueStart = 0;
  let queueEnd = 0;

  const enqueue = (pixelIndex: number) => {
    if (visited[pixelIndex] || !isBackgroundCandidate(pixelIndex)) return;
    visited[pixelIndex] = 1;
    queue[queueEnd] = pixelIndex;
    queueEnd += 1;
  };

  for (const pixelIndex of perimeter) enqueue(pixelIndex);

  while (queueStart < queueEnd) {
    const pixelIndex = queue[queueStart];
    queueStart += 1;
    const x = pixelIndex % width;
    const y = Math.floor(pixelIndex / width);
    if (x > 0) enqueue(pixelIndex - 1);
    if (x + 1 < width) enqueue(pixelIndex + 1);
    if (y > 0) enqueue(pixelIndex - width);
    if (y + 1 < height) enqueue(pixelIndex + width);
  }

  const removed = queueEnd;
  // Reject destructive masks. This catches cases where the backdrop and a
  // light garment are too similar to separate safely.
  if (removed / Math.max(1, pixelCount) > 0.92 || pixelCount - removed < pixelCount * 0.08) {
    return unchanged("preserved");
  }

  const coreLeft = Math.floor(width * 0.35);
  const coreRight = Math.ceil(width * 0.65);
  const coreTop = Math.floor(height * 0.3);
  const coreBottom = Math.ceil(height * 0.7);
  let corePixels = 0;
  let removedCorePixels = 0;
  for (let y = coreTop; y < coreBottom; y += 1) {
    for (let x = coreLeft; x < coreRight; x += 1) {
      corePixels += 1;
      if (visited[y * width + x]) removedCorePixels += 1;
    }
  }
  if (removedCorePixels / Math.max(1, corePixels) > 0.08) {
    return unchanged("preserved");
  }

  for (let pixelIndex = 0; pixelIndex < pixelCount; pixelIndex += 1) {
    if (!visited[pixelIndex]) continue;
    data[pixelIndex * channels + 3] = 0;
  }

  return { buffer: await sharp(data, { raw: info }).png().toBuffer(), backgroundProcessing: "removed" as const };
}

const SOURCE_FILE_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:jpe?g|png|webp|gif)$/i;
const VARIANT_FILE_PATTERN = /^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})(?:-(?:thumb|thumbnail|detail|banner))?\.webp$/i;

async function resolveProductImageSource(directory: string, imageUrl: unknown) {
  if (typeof imageUrl !== "string" || imageUrl.length > 2048) return null;
  let filename: string;
  try {
    const pathname = decodeURIComponent(new URL(imageUrl, "https://local.invalid").pathname);
    if (!pathname.startsWith("/uploads/") || pathname.split("/").length !== 3) return null;
    filename = path.posix.basename(pathname);
  } catch {
    return null;
  }

  if (SOURCE_FILE_PATTERN.test(filename)) {
    const sourcePath = path.join(directory, filename);
    try {
      const stat = await lstat(sourcePath);
      return stat.isFile() && !stat.isSymbolicLink() ? { filename, buffer: await readFile(sourcePath) } : null;
    } catch {
      return null;
    }
  }

  const match = filename.match(VARIANT_FILE_PATTERN);
  if (!match) return null;
  const [, imageId] = match;
  let sourceFilename: string | null = null;
  const manifestPath = path.join(directory, `${imageId}.source.json`);
  try {
    const parsed = JSON.parse(await readFile(manifestPath, "utf8")) as { sourceFilename?: unknown };
    if (typeof parsed.sourceFilename === "string" && SOURCE_FILE_PATTERN.test(parsed.sourceFilename)) {
      sourceFilename = parsed.sourceFilename;
    }
  } catch {
    // Older uploads have no manifest; the original UUID file remains the fallback.
  }

  if (!sourceFilename) {
    const candidates = [".jpg", ".jpeg", ".png", ".webp", ".gif"].map(extension => `${imageId}${extension}`);
    for (const candidate of candidates) {
      try {
        const stat = await lstat(path.join(directory, candidate));
        if (stat.isFile() && !stat.isSymbolicLink()) {
          sourceFilename = candidate;
          break;
        }
      } catch {
        // Keep checking only the fixed, allowlisted source extensions.
      }
    }
  }
  if (!sourceFilename) return null;

  try {
    const sourcePath = path.join(directory, sourceFilename);
    const stat = await lstat(sourcePath);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    return { filename: sourceFilename, buffer: await readFile(sourcePath) };
  } catch {
    return null;
  }
}

async function buildProductImageVariantsWithStatus(buffer: Buffer, options: ProductImageVariantOptions = {}) {
  const normalized = await normalizeProductImage(buffer, Boolean(options.removeNeutralBackground));
  const entries = await Promise.all(
    Object.entries(PRODUCT_IMAGE_VARIANTS).map(async ([key, config]) => {
      const output = await sharp(normalized.buffer, { animated: false })
        .resize({
          width: config.width,
          height: config.height,
          fit: "contain",
          position: "center",
          background: PRODUCT_IMAGE_BACKGROUND,
        })
        .webp({ quality: 88, alphaQuality: 100, effort: 4 })
        .toBuffer();

      return [key, output] as const;
    }),
  );

  return {
    variants: Object.fromEntries(entries) as Record<keyof typeof PRODUCT_IMAGE_VARIANTS, Buffer>,
    backgroundProcessing: normalized.backgroundProcessing,
  };
}

export async function buildProductImageVariants(buffer: Buffer, options: ProductImageVariantOptions = {}) {
  return (await buildProductImageVariantsWithStatus(buffer, options)).variants;
}

function buildAbsoluteUploadUrl(req: Request, relativePath: string) {
  const protocol = String(req.headers["x-forwarded-proto"] || req.protocol || "https").split(",")[0].trim();
  const host = String(req.headers["x-forwarded-host"] || req.get("host") || "").split(",")[0].trim();

  if (!host) return relativePath;
  return `${protocol}://${host}${relativePath}`;
}

router.post("/", requireAdminUser, async (req, res) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const user = authReq.authUser;
    if (!user) {
      res.status(401).json(buildApiErrorResponse({
        status: 401,
        code: "AUTH_REQUIRED",
        message: "Faça login para continuar.",
      }));
      return;
    }

    upload.single("file")(req, res, async uploadError => {
      if (uploadError) {
        securityLog("warn", "upload.rejected", {
          userId: user.id,
          requestIp: req.ip || "unknown",
          reason: uploadError.message,
        });
        res.status(400).json(buildApiErrorResponse({
          status: 400,
          code: "INVALID_UPLOAD",
          message: uploadError.message || "Upload inválido.",
        }));
        return;
      }

      try {
        if (!req.file) {
          res.status(400).json(buildApiErrorResponse({
            status: 400,
            code: "FILE_REQUIRED",
            message: "Selecione um arquivo para enviar.",
          }));
          return;
        }

        const { originalname, buffer, mimetype, size } = req.file;
        if (!ALLOWED_MIME_TYPES.has(mimetype)) {
          res.status(400).json(buildApiErrorResponse({
            status: 400,
            code: "INVALID_FILE_TYPE",
            message: "Tipo de arquivo não permitido.",
          }));
          return;
        }

        if (size > MAX_UPLOAD_SIZE_BYTES) {
          res.status(400).json(buildApiErrorResponse({
            status: 400,
            code: "FILE_TOO_LARGE",
            message: "O arquivo excede o tamanho máximo permitido.",
          }));
          return;
        }

        const id = randomUUID();
        const filename = `${id}${sanitizeExtension(originalname)}`;

        let variantBuffers: Record<keyof typeof PRODUCT_IMAGE_VARIANTS, Buffer>;
        let backgroundProcessing: ProductImageBackgroundProcessing;
        try {
          const productUpload = req.body?.purpose !== "promotion";
          const removeBackground = productUpload && req.body?.backgroundMode !== "preserve";
          const processed = await buildProductImageVariantsWithStatus(buffer, {
            removeNeutralBackground: removeBackground,
          });
          variantBuffers = processed.variants;
          backgroundProcessing = !removeBackground && productUpload
            ? "preserved"
            : processed.backgroundProcessing;
        } catch {
          securityLog("warn", "upload.image_processing_failed", {
            userId: user.id,
            requestIp: req.ip || "unknown",
            reason: "image_processing_failed",
          });
          res.status(422).json(buildApiErrorResponse({
            status: 422,
            code: "IMAGE_PROCESSING_FAILED",
            message: "Não foi possível preparar as versões da imagem. Tente novamente com outro arquivo.",
          }));
          return;
        }

        const variantFiles = {
          thumbnail: `${id}-${PRODUCT_IMAGE_VARIANTS.thumbnail.suffix}.webp`,
          detail: `${id}-${PRODUCT_IMAGE_VARIANTS.detail.suffix}.webp`,
          banner: `${id}-${PRODUCT_IMAGE_VARIANTS.banner.suffix}.webp`,
        } as const;

        const uploadsDirectory = getProductImageStorageDirectory({
          isProduction: ENV.isProduction,
          cwd: process.cwd(),
          volumeMountPath: process.env.RAILWAY_VOLUME_MOUNT_PATH,
        });
        const localFiles = [
          [filename, buffer],
          [variantFiles.thumbnail, variantBuffers.thumbnail],
          [variantFiles.detail, variantBuffers.detail],
          [variantFiles.banner, variantBuffers.banner],
        ] as const;

        if (ENV.isProduction) {
          if (!uploadsDirectory) {
            res.status(503).json(buildApiErrorResponse({
              status: 503,
              code: "PERSISTENT_STORAGE_UNAVAILABLE",
              message: "O armazenamento persistente de imagens está indisponível. Tente novamente mais tarde.",
            }));
            return;
          }
          let localPaths: Array<{ filename: string; relativeUrl: string }>;
          try {
            localPaths = await writeProductImageBatch(
              uploadsDirectory,
              localFiles.map(([localFilename, localBuffer]) => ({ filename: localFilename, buffer: localBuffer })),
              { requireExistingDirectory: true },
            );
          } catch {
            securityLog("error", "upload.persistent_volume_write_failed", {
              userId: user.id,
              requestIp: req.ip || "unknown",
              reason: "volume_write_failed",
            });
            res.status(503).json(buildApiErrorResponse({
              status: 503,
              code: "PERSISTENT_STORAGE_UNAVAILABLE",
              message: "O armazenamento persistente de imagens está indisponível. Tente novamente mais tarde.",
            }));
            return;
          }
          const [localOriginal, localThumbnail, localDetail, localBanner] = localPaths;
          const originalUrl = buildAbsoluteUploadUrl(req, localOriginal.relativeUrl);
          const thumbnailUrl = buildAbsoluteUploadUrl(req, localThumbnail.relativeUrl);
          const detailUrl = buildAbsoluteUploadUrl(req, localDetail.relativeUrl);
          const bannerUrl = buildAbsoluteUploadUrl(req, localBanner.relativeUrl);
          securityLog("info", "upload.saved_local", {
            userId: user.id,
            requestIp: req.ip || "unknown",
            storage: "railway-volume",
            fileName: filename,
          });
          res.json({ success: true, url: detailUrl, originalUrl, thumbnailUrl, detailUrl, bannerUrl, filename, storage: "railway-volume", backgroundProcessing });
          return;
        }

        try {
          const [{ url: originalUrl }, { url: thumbnailUrl }, { url: detailUrl }, { url: bannerUrl }] = await Promise.all([
            storagePut(`uploads/${filename}`, buffer, mimetype),
            storagePut(`uploads/${variantFiles.thumbnail}`, variantBuffers.thumbnail, "image/webp"),
            storagePut(`uploads/${variantFiles.detail}`, variantBuffers.detail, "image/webp"),
            storagePut(`uploads/${variantFiles.banner}`, variantBuffers.banner, "image/webp"),
          ]);
          securityLog("info", "upload.saved_remote", { userId: user.id, requestIp: req.ip || "unknown", fileName: filename });
          const responseUrls = {
            originalUrl,
            thumbnailUrl,
            detailUrl,
            bannerUrl,
            storage: "remote" as const,
          };

          res.json({
            success: true,
            url: responseUrls.detailUrl,
            originalUrl: responseUrls.originalUrl,
            thumbnailUrl: responseUrls.thumbnailUrl,
            detailUrl: responseUrls.detailUrl,
            bannerUrl: responseUrls.bannerUrl,
            filename,
            storage: responseUrls.storage,
            backgroundProcessing,
          });
          return;
        } catch {
          securityLog("warn", "upload.remote_storage_unavailable", {
            userId: user.id,
            requestIp: req.ip || "unknown",
            reason: "provider_unavailable",
          });
          if (!uploadsDirectory) {
            res.status(503).json(buildApiErrorResponse({
              status: 503,
              code: "PERSISTENT_STORAGE_UNAVAILABLE",
              message: "O armazenamento persistente de imagens está indisponível. Tente novamente mais tarde.",
            }));
            return;
          }
          let localPaths: Array<{ filename: string; relativeUrl: string }>;
          try {
            localPaths = await writeProductImageBatch(
              uploadsDirectory,
              localFiles.map(([localFilename, localBuffer]) => ({ filename: localFilename, buffer: localBuffer })),
              { requireExistingDirectory: ENV.isProduction },
            );
          } catch {
            securityLog("error", "upload.persistent_volume_write_failed", {
              userId: user.id,
              requestIp: req.ip || "unknown",
              reason: "volume_write_failed",
            });
            res.status(503).json(buildApiErrorResponse({
              status: 503,
              code: "PERSISTENT_STORAGE_UNAVAILABLE",
              message: "O armazenamento persistente de imagens está indisponível. Tente novamente mais tarde.",
            }));
            return;
          }
          const [localOriginal, localThumbnail, localDetail, localBanner] = localPaths;
          const localOriginalUrl = buildAbsoluteUploadUrl(req, localOriginal.relativeUrl);
          const localThumbnailUrl = buildAbsoluteUploadUrl(req, localThumbnail.relativeUrl);
          const localDetailUrl = buildAbsoluteUploadUrl(req, localDetail.relativeUrl);
          const localBannerUrl = buildAbsoluteUploadUrl(req, localBanner.relativeUrl);
          const storage = ENV.isProduction ? "railway-volume" : "local-development";
          securityLog("info", "upload.saved_local", {
            userId: user.id,
            requestIp: req.ip || "unknown",
            storage,
            fileName: filename,
          });
          res.json({ success: true, url: localDetailUrl, originalUrl: localOriginalUrl, thumbnailUrl: localThumbnailUrl, detailUrl: localDetailUrl, bannerUrl: localBannerUrl, filename, storage, backgroundProcessing });
        }
      } catch (error) {
        securityLog("error", "upload.failed", {
          userId: user.id,
          requestIp: req.ip || "unknown",
          reason: "upload_failed",
        });
        res.status(500).json(buildApiErrorResponse({
          status: 500,
          code: "UPLOAD_FAILED",
          message: "Não foi possível enviar o arquivo.",
        }));
      }
    });
  } catch {
    res.status(401).json(buildApiErrorResponse({
      status: 401,
      code: "AUTH_REQUIRED",
      message: "Faça login para continuar.",
    }));
  }
});

router.post("/reprocess", requireAdminUser, async (req, res) => {
  const authReq = req as AuthenticatedRequest;
  const user = authReq.authUser;
  if (!user) {
    res.status(401).json(buildApiErrorResponse({ status: 401, code: "AUTH_REQUIRED", message: "Faça login para continuar." }));
    return;
  }

  const mode = req.body?.mode;
  if (mode !== "remove" && mode !== "preserve") {
    res.status(400).json(buildApiErrorResponse({
      status: 400,
      code: "INVALID_BACKGROUND_MODE",
      message: "Escolha remover o fundo ou preservar o original.",
    }));
    return;
  }

  const uploadsDirectory = getProductImageStorageDirectory({
    isProduction: ENV.isProduction,
    cwd: process.cwd(),
    volumeMountPath: process.env.RAILWAY_VOLUME_MOUNT_PATH,
  });
  if (!uploadsDirectory) {
    res.status(503).json(buildApiErrorResponse({
      status: 503,
      code: "PERSISTENT_STORAGE_UNAVAILABLE",
      message: "O armazenamento persistente de imagens está indisponível.",
    }));
    return;
  }

  try {
    if (ENV.isProduction) {
      const stat = await lstat(uploadsDirectory);
      const mounts = await readFile("/proc/self/mountinfo", "utf8");
      if (!stat.isDirectory() || stat.isSymbolicLink() || !mounts.split("\n").some(line => line.split(" ")[4] === path.resolve(uploadsDirectory))) {
        throw new Error("volume_not_mounted");
      }
    }
    const source = await resolveProductImageSource(uploadsDirectory, req.body?.imageUrl);
    if (!source) {
      res.status(404).json(buildApiErrorResponse({
        status: 404,
        code: "IMAGE_SOURCE_UNAVAILABLE",
        message: "O arquivo original desta imagem não está disponível para reprocessamento. Envie o original novamente.",
      }));
      return;
    }

    const processed = await buildProductImageVariantsWithStatus(source.buffer, {
      removeNeutralBackground: mode === "remove",
    });
    const imageId = randomUUID();
    const variantFiles = {
      thumbnail: `${imageId}-${PRODUCT_IMAGE_VARIANTS.thumbnail.suffix}.webp`,
      detail: `${imageId}-${PRODUCT_IMAGE_VARIANTS.detail.suffix}.webp`,
      banner: `${imageId}-${PRODUCT_IMAGE_VARIANTS.banner.suffix}.webp`,
    } as const;
    const sourceManifest = `${imageId}.source.json`;
    const manifest = Buffer.from(JSON.stringify({
      version: 1,
      sourceFilename: source.filename,
      sourceSha256: createHash("sha256").update(source.buffer).digest("hex"),
      backgroundMode: mode,
    }));
    const saved = await writeProductImageBatch(uploadsDirectory, [
      { filename: variantFiles.thumbnail, buffer: processed.variants.thumbnail },
      { filename: variantFiles.detail, buffer: processed.variants.detail },
      { filename: variantFiles.banner, buffer: processed.variants.banner },
      { filename: sourceManifest, buffer: manifest },
    ], { requireExistingDirectory: ENV.isProduction });
    const urls = Object.fromEntries(saved.map(file => [path.basename(file.filename), buildAbsoluteUploadUrl(req, file.relativeUrl)]));
    const status = mode === "preserve" ? "preserved" : processed.backgroundProcessing;
    securityLog("info", "upload.image_reprocessed", {
      userId: user.id,
      requestIp: req.ip || "unknown",
      mode,
      backgroundProcessing: status,
      sourceSha256: createHash("sha256").update(source.buffer).digest("hex"),
    });
    res.json({
      success: true,
      originalUrl: buildAbsoluteUploadUrl(req, `/uploads/${source.filename}`),
      thumbnailUrl: urls[variantFiles.thumbnail],
      detailUrl: urls[variantFiles.detail],
      bannerUrl: urls[variantFiles.banner],
      backgroundProcessing: status,
    });
  } catch {
    securityLog("error", "upload.image_reprocess_failed", {
      userId: user.id,
      requestIp: req.ip || "unknown",
      reason: ENV.isProduction ? "persistent_storage_or_processing_failed" : "processing_failed",
    });
    res.status(503).json(buildApiErrorResponse({
      status: 503,
      code: "IMAGE_REPROCESS_FAILED",
      message: "Não foi possível reprocessar esta imagem. O original foi preservado; tente novamente.",
    }));
  }
});

export default router;
