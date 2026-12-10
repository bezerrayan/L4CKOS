import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getProductImageStorageDirectory, writeProductImageBatch } from "./productImageStorage";

describe("persistent product image storage", () => {
  it("allows the production path only at the dedicated volume mount", () => {
    expect(getProductImageStorageDirectory({
      isProduction: true,
      cwd: "/app",
      volumeMountPath: "/app/uploads",
    })).toBe("/app/uploads");
    expect(getProductImageStorageDirectory({
      isProduction: true,
      cwd: "/app",
      volumeMountPath: "/var/lib/mysql",
    })).toBeNull();
    expect(getProductImageStorageDirectory({ isProduction: true, cwd: "/srv/app" })).toBeNull();
    expect(getProductImageStorageDirectory({ isProduction: true, cwd: "/app" })).toBe("/app/uploads");
  });

  it("rejects an existing ordinary directory when a persistent mount is required", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "l4ckos-unmounted-"));
    try {
      await expect(writeProductImageBatch(directory, [{filename:"test.webp",buffer:Buffer.from("test")}], {requireExistingDirectory:true})).rejects.toThrow("unavailable");
      expect(await readdir(directory)).toEqual([]);
    } finally { await rm(directory, {recursive:true,force:true}); }
  });

  it("stages and publishes the complete image set", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "l4ckos-images-"));
    const directory = path.join(root, "uploads");
    try {
      const result = await writeProductImageBatch(directory, [
        { filename: "product.jpg", buffer: Buffer.from("original") },
        { filename: "product-detail.webp", buffer: Buffer.from("detail") },
      ]);
      expect(result.map(file => file.relativeUrl)).toEqual([
        "/uploads/product.jpg",
        "/uploads/product-detail.webp",
      ]);
      expect(await readFile(path.join(directory, "product.jpg"), "utf8")).toBe("original");
      expect(await readFile(path.join(directory, "product-detail.webp"), "utf8")).toBe("detail");
      expect((await readdir(directory)).some(name => name.endsWith(".partial"))).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rolls back files from a partial batch without replacing existing images", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "l4ckos-images-"));
    try {
      await writeFile(path.join(root, "existing.webp"), "keep-this-image");
      await expect(writeProductImageBatch(root, [
        { filename: "new.webp", buffer: Buffer.from("new-image") },
        { filename: "existing.webp", buffer: Buffer.from("replacement") },
      ])).rejects.toThrow("Persistent product image write failed");
      expect(await readFile(path.join(root, "existing.webp"), "utf8")).toBe("keep-this-image");
      await expect(readFile(path.join(root, "new.webp"))).rejects.toMatchObject({ code: "ENOENT" });
      expect((await readdir(root)).some(name => name.endsWith(".partial"))).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("fails closed when the configured production volume directory is absent", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "l4ckos-images-"));
    const missingDirectory = path.join(root, "not-mounted");
    try {
      await expect(writeProductImageBatch(missingDirectory, [
        { filename: "image.webp", buffer: Buffer.from("image") },
      ], { requireExistingDirectory: true })).rejects.toThrow("Persistent product image volume is unavailable");
      await expect(readdir(root)).resolves.toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
