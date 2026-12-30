import { comparable } from "./posix-folders.js";

/**
 * The text two folders are compared by (C-24): without case on Windows, exactly on Linux, and
 * without case or Unicode form on macOS. It's only ever compared, never opened (C-27).
 */
export function folderKey(
  path: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return platform === "win32" ? path.toLowerCase() : comparable(path, platform);
}
