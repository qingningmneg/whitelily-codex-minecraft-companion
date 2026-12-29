import { join } from "node:path";
import { AtomicJsonFile, nodeAtomicJsonFileIo } from "../../../src/storage/atomicJsonFile.js";

// Only the main process knows the fixed path. Use the same identity checks
// as core storage, without creating directories or resurrecting a backup.
export function createHousePreviewReader(dataRoot: string) {
  const file = new AtomicJsonFile({
    path: join(dataRoot, "data", "house-preview.json"),
    rootDirectory: dataRoot,
    validate: (value) => value,
    recoverFromBackup: false,
    io: {
      ...nodeAtomicJsonFileIo,
      async lstat(path) {
        const info = await nodeAtomicJsonFileIo.lstat(path);
        if (info.isFile() && info.nlink !== 1 && info.nlink !== 1n)
          throw new Error("invalid house preview file");
        return info;
      },
    },
  });
  return async (): Promise<unknown> => {
    const bytes = await file.readVerifiedBytes(1536 * 1024);
    if (!bytes) return null;
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  };
}
