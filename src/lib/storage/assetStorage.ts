import fs from "node:fs";
import path from "node:path";
import { getConfig } from "../config";
import { sha256 } from "../ids";

/**
 * Asset storage abstraction. The local filesystem implementation can later be
 * swapped for object storage without touching business logic.
 */
export interface AssetStorage {
  put(key: string, data: Buffer): Promise<{ key: string; bytes: number; contentHash: string }>;
  get(key: string): Promise<Buffer>;
  exists(key: string): boolean;
  /** Absolute local path for tools that need files (FFmpeg, renderer). */
  localPath(key: string): string;
  remove(key: string): Promise<void>;
}

export class PathTraversalError extends Error {
  constructor(key: string) {
    super(`Rejected unsafe storage key: ${key}`);
    this.name = "PathTraversalError";
  }
}

/** Resolves `key` under `root`, rejecting anything that escapes it. */
export function safeJoin(root: string, key: string): string {
  if (!key || key.includes("\0") || path.isAbsolute(key) || /(^|[\\/])\.\.([\\/]|$)/.test(key)) throw new PathTraversalError(key);
  const resolved = path.resolve(root, key);
  const rootResolved = path.resolve(root);
  if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) throw new PathTraversalError(key);
  return resolved;
}

export class LocalAssetStorage implements AssetStorage {
  constructor(private readonly root: string) {
    fs.mkdirSync(root, { recursive: true });
  }

  async put(key: string, data: Buffer) {
    const file = safeJoin(this.root, key);
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fs.promises.writeFile(tmp, data);
    await fs.promises.rename(tmp, file); // atomic on the same filesystem
    return { key, bytes: data.length, contentHash: sha256(data) };
  }

  get(key: string) {
    return fs.promises.readFile(safeJoin(this.root, key));
  }

  exists(key: string) {
    try {
      return fs.statSync(safeJoin(this.root, key)).isFile();
    } catch {
      return false;
    }
  }

  localPath(key: string) {
    return safeJoin(this.root, key);
  }

  async remove(key: string) {
    await fs.promises.rm(safeJoin(this.root, key), { force: true });
  }
}

let storage: AssetStorage | undefined;

export function getStorage(): AssetStorage {
  if (!storage) storage = new LocalAssetStorage(getConfig().assetsDir);
  return storage;
}

export function setStorage(s: AssetStorage | undefined) {
  storage = s;
}

export function extensionFor(mime: string): string {
  return (
    {
      "image/png": "png",
      "image/jpeg": "jpg",
      "image/webp": "webp",
      "audio/wav": "wav",
      "audio/x-wav": "wav",
      "audio/wave": "wav",
      "audio/mpeg": "mp3",
      "audio/mp3": "mp3",
      "video/mp4": "mp4",
      "application/json": "json",
    }[mime] ?? "bin"
  );
}

/** Magic-byte sniffing for uploaded files; never trust the client's content type. */
export function sniffMime(buf: Buffer): string | undefined {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WAVE") return "audio/wav";
  if (buf.length >= 3 && (buf.toString("ascii", 0, 3) === "ID3" || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0))) return "audio/mpeg";
  if (buf.length >= 12 && buf.toString("ascii", 4, 8) === "ftyp") return "video/mp4";
  return undefined;
}
