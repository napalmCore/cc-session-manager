/** A folder's own name, or its whole path when it has none, such as a drive root or `/` (FR-51). */
export function folderTitle(path: string): string {
  const parts = path.split(/[\\/]+/).filter((part) => part !== "");
  const last = parts.at(-1);
  if (last === undefined) return path;
  return parts.length === 1 && /^[A-Za-z]:$/.test(last) ? path : last;
}
