import { lstat, mkdir, readFile, realpath, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

const STORAGE_KEY_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface StorageAdapter {
  put(storageKey: string, content: Uint8Array): Promise<void>;
  get(storageKey: string): Promise<Buffer>;
  delete(storageKey: string): Promise<void>;
}

function isWithin(parent: string, child: string): boolean {
  const relativePath = path.relative(parent, child);
  return relativePath === "" || (!relativePath.startsWith(`..${path.sep}`) && relativePath !== ".." && !path.isAbsolute(relativePath));
}

function configuredRoot(): string {
  const configured = process.env.SOURCE_STORAGE_DIR?.trim();
  if (!configured) {
    return path.resolve(process.cwd(), ".private-storage", "source-materials");
  }
  if (!path.isAbsolute(configured)) {
    throw new Error("SOURCE_STORAGE_DIR must be an absolute path.");
  }
  return path.resolve(configured);
}

export class LocalStorageAdapter implements StorageAdapter {
  constructor(private readonly rootDirectory = configuredRoot()) {}

  private async getFilePath(storageKey: string): Promise<string> {
    if (!STORAGE_KEY_PATTERN.test(storageKey)) {
      throw new Error("Invalid storage key.");
    }

    await mkdir(this.rootDirectory, { recursive: true, mode: 0o700 });
    const root = await realpath(this.rootDirectory);
    const publicDirectory = path.resolve(process.cwd(), "public");
    if (isWithin(publicDirectory, root)) {
      throw new Error("Source storage must be outside the public directory.");
    }

    const filePath = path.resolve(root, storageKey);
    if (!isWithin(root, filePath) || filePath === root) {
      throw new Error("Storage key resolves outside the storage directory.");
    }

    return filePath;
  }

  async put(storageKey: string, content: Uint8Array): Promise<void> {
    const filePath = await this.getFilePath(storageKey);
    await writeFile(filePath, content, { flag: "wx", mode: 0o600 });
  }

  async get(storageKey: string): Promise<Buffer> {
    const filePath = await this.getFilePath(storageKey);
    const file = await lstat(filePath);
    if (!file.isFile()) {
      throw new Error("Stored material is not a regular file.");
    }
    return readFile(filePath);
  }

  async delete(storageKey: string): Promise<void> {
    const filePath = await this.getFilePath(storageKey);
    try {
      const file = await lstat(filePath);
      if (!file.isFile()) {
        throw new Error("Stored material is not a regular file.");
      }
      await unlink(filePath);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return;
      }
      throw error;
    }
  }
}
