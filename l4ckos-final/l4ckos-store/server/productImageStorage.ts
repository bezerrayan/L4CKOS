import { open, link, mkdir, lstat, unlink, readFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

export type ProductImageFile = { filename: string; buffer: Buffer };

const SAFE_FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;

/**
 * In production, /app/uploads is an eligible destination only when the
 * configured mount agrees with the path. Writes still verify the live mount in
 * /proc/self/mountinfo before publishing any file.
 */
export function getProductImageStorageDirectory(options: {
  isProduction: boolean;
  cwd?: string;
  volumeMountPath?: string;
}): string | null {
  const cwd = options.cwd ?? process.cwd();
  const uploadDirectory = path.resolve(cwd, "uploads");
  if (!options.isProduction) return uploadDirectory;

  const expectedVolumeDirectory = path.resolve("/app/uploads");
  const configuredMountPath = options.volumeMountPath?.trim();
  if (uploadDirectory !== expectedVolumeDirectory) return null;
  if (configuredMountPath && path.resolve(configuredMountPath) !== expectedVolumeDirectory) return null;
  return uploadDirectory;
}

/**
 * Writes an image and all derived variants as one best-effort filesystem batch.
 * Files are staged in the target directory and linked into place atomically;
 * if any stage/commit fails, files created by this batch are removed.
 */
export async function writeProductImageBatch(
  directory: string,
  files: readonly ProductImageFile[],
  options: { requireExistingDirectory?: boolean } = {},
): Promise<Array<{ filename: string; relativeUrl: string }>> {
  if (!files.length || files.some(file => !SAFE_FILENAME.test(file.filename) || !Buffer.isBuffer(file.buffer))) {
    throw new Error("Invalid product image batch");
  }
  if (new Set(files.map(file => file.filename)).size !== files.length) {
    throw new Error("Invalid product image batch");
  }

  const targetDirectory = path.resolve(directory);
  if (options.requireExistingDirectory) {
    try {
      const directoryStat = await lstat(targetDirectory);
      if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) throw new Error();
      const mounts = await readFile("/proc/self/mountinfo", "utf8");
      const mounted = mounts.split("\n").some(line => line.split(" ")[4] === targetDirectory);
      if (!mounted) throw new Error();
    } catch {
      throw new Error("Persistent product image volume is unavailable");
    }
  } else {
    await mkdir(targetDirectory, { recursive: true });
  }

  const staged: Array<{ temporaryPath: string; finalPath: string; filename: string }> = [];
  const published: string[] = [];
  try {
    for (const file of files) {
      const finalPath = path.join(targetDirectory, file.filename);
      const temporaryPath = path.join(targetDirectory, `.upload-${randomUUID()}.partial`);
      staged.push({ temporaryPath, finalPath, filename: file.filename });
      const handle = await open(temporaryPath, "wx", 0o600);
      try {
        await handle.writeFile(file.buffer);
        await handle.sync();
      } finally {
        await handle.close();
      }
    }

    for (const file of staged) {
      await link(file.temporaryPath, file.finalPath);
      published.push(file.finalPath);
      await unlink(file.temporaryPath);
    }

    return staged.map(file => ({ filename: file.filename, relativeUrl: `/uploads/${file.filename}` }));
  } catch {
    await Promise.all([
      ...published.map(filePath => unlink(filePath).catch(() => undefined)),
      ...staged.map(file => unlink(file.temporaryPath).catch(() => undefined)),
    ]);
    throw new Error("Persistent product image write failed");
  }
}
