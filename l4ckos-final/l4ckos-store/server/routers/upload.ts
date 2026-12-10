import { Request, Router } from "express";
import multer from "multer";
import path from "node:path";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { storagePut } from "../storage";
import { AuthenticatedRequest, requireAdminUser } from "../_core/httpAuth";
import { buildApiErrorResponse } from "../_core/appErrors";
import { securityLog } from "../_core/security";
import { ENV } from "../_core/env";
import { getProductImageStorageDirectory, writeProductImageBatch } from "../productImageStorage";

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
  removeCheckerboardBackground?: boolean;
};

async function normalizeProductImage(buffer: Buffer, removeCheckerboardBackground: boolean) {
  const normalized = sharp(buffer, { animated: false })
    .rotate()
    .resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true })
    .ensureAlpha();

  if (!removeCheckerboardBackground) {
    return normalized.png().toBuffer();
  }

  const { data, info } = await normalized.raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  const pixelCount = width * height;

  const isNeutralLight = (pixelIndex: number, minimumChannel: number, maximumSpread: number) => {
    const offset = pixelIndex * channels;
    const red = data[offset];
    const green = data[offset + 1];
    const blue = data[offset + 2];
    const alpha = data[offset + 3];
    const minimum = Math.min(red, green, blue);
    const maximum = Math.max(red, green, blue);
    return alpha > 0 && minimum >= minimumChannel && maximum - minimum <= maximumSpread;
  };

  const perimeter: number[] = [];
  for (let x = 0; x < width; x += 1) {
    perimeter.push(x, (height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y += 1) {
    perimeter.push(y * width, y * width + width - 1);
  }

  let lightEdges = 0;
  let darkestEdge = 255;
  let brightestEdge = 0;
  for (const pixelIndex of perimeter) {
    if (!isNeutralLight(pixelIndex, 185, 24)) continue;
    lightEdges += 1;
    const offset = pixelIndex * channels;
    const luminance = Math.round((data[offset] + data[offset + 1] + data[offset + 2]) / 3);
    darkestEdge = Math.min(darkestEdge, luminance);
    brightestEdge = Math.max(brightestEdge, luminance);
  }

  const hasBakedCheckerboard =
    lightEdges / Math.max(1, perimeter.length) >= 0.7 &&
    brightestEdge - darkestEdge >= 8;

  if (!hasBakedCheckerboard) {
    return sharp(data, { raw: info }).png().toBuffer();
  }

  const visited = new Uint8Array(pixelCount);
  const queue = new Int32Array(pixelCount);
  let queueStart = 0;
  let queueEnd = 0;

  const enqueue = (pixelIndex: number) => {
    if (visited[pixelIndex] || !isNeutralLight(pixelIndex, 145, 45)) return;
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

  for (let pixelIndex = 0; pixelIndex < pixelCount; pixelIndex += 1) {
    if (visited[pixelIndex]) data[pixelIndex * channels + 3] = 0;
  }

  return sharp(data, { raw: info }).png().toBuffer();
}

export async function buildProductImageVariants(buffer: Buffer, options: ProductImageVariantOptions = {}) {
  const normalizedBuffer = await normalizeProductImage(buffer, Boolean(options.removeCheckerboardBackground));
  const entries = await Promise.all(
    Object.entries(PRODUCT_IMAGE_VARIANTS).map(async ([key, config]) => {
      const output = await sharp(normalizedBuffer, { animated: false })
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

  return Object.fromEntries(entries) as Record<keyof typeof PRODUCT_IMAGE_VARIANTS, Buffer>;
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
        try {
          variantBuffers = await buildProductImageVariants(buffer, {
            removeCheckerboardBackground: req.body?.purpose !== "promotion",
          });
        } catch (processingError) {
          securityLog("warn", "upload.image_processing_failed", {
            userId: user.id,
            requestIp: req.ip || "unknown",
            reason: processingError instanceof Error ? processingError.message : "unknown",
          });
          variantBuffers = {
            thumbnail: buffer,
            detail: buffer,
            banner: buffer,
          };
        }

        const variantFiles = {
          thumbnail: `${id}-${PRODUCT_IMAGE_VARIANTS.thumbnail.suffix}.webp`,
          detail: `${id}-${PRODUCT_IMAGE_VARIANTS.detail.suffix}.webp`,
          banner: `${id}-${PRODUCT_IMAGE_VARIANTS.banner.suffix}.webp`,
        } as const;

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
          });
          return;
        } catch {
          securityLog("warn", "upload.remote_storage_unavailable", {
            userId: user.id,
            requestIp: req.ip || "unknown",
            reason: "provider_unavailable",
          });
          const uploadsDirectory = getProductImageStorageDirectory({
            isProduction: ENV.isProduction,
            cwd: process.cwd(),
            volumeName: process.env.RAILWAY_VOLUME_NAME,
            volumeMountPath: process.env.RAILWAY_VOLUME_MOUNT_PATH,
          });
          if (!uploadsDirectory) {
            res.status(503).json(buildApiErrorResponse({
              status: 503,
              code: "PERSISTENT_STORAGE_UNAVAILABLE",
              message: "O armazenamento persistente de imagens está indisponível. Tente novamente mais tarde.",
            }));
            return;
          }
          const localFiles = [
            [filename, buffer],
            [variantFiles.thumbnail, variantBuffers.thumbnail],
            [variantFiles.detail, variantBuffers.detail],
            [variantFiles.banner, variantBuffers.banner],
          ] as const;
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
          res.json({ success: true, url: localDetailUrl, originalUrl: localOriginalUrl, thumbnailUrl: localThumbnailUrl, detailUrl: localDetailUrl, bannerUrl: localBannerUrl, filename, storage });
        }
      } catch (error) {
        securityLog("error", "upload.failed", {
          userId: user.id,
          requestIp: req.ip || "unknown",
          reason: error instanceof Error ? error.message : "unknown",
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

export default router;
