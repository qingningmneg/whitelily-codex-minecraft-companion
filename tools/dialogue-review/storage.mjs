import {
  lstatSync,
  realpathSync,
  mkdirSync,
  readFileSync,
  openSync,
  writeFileSync,
  linkSync,
  renameSync,
  fsyncSync,
  closeSync,
  unlinkSync,
  rmSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve, dirname, join, basename } from "node:path";
import { decode, encode, insist, reviewerId } from "./review.mjs";

export const here = import.meta.dirname;
export const ballots = join(here, ".ballots");

export function checkDir(dir) {
  insist(
    dirname(resolve(dir)) === here &&
      (/^[.]run-[A-Za-z0-9-]+$/.test(basename(dir)) || dir === ballots),
  );
  const s = lstatSync(dir);
  insist(s.isDirectory() && !s.isSymbolicLink() && realpathSync.native(dir) === resolve(dir));
}
export function clearRun(dir) {
  checkDir(dir);
  insist(dir !== ballots);
  rmSync(dir, { recursive: true, maxRetries: 4, retryDelay: 100 });
}
export function ensureBallots(panel) {
  try {
    mkdirSync(ballots, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  checkDir(ballots);
  bindBatch(ballots, panel);
}
export function bindBatch(dir, panel) {
  checkDir(dir);
  const path = join(dir, "batch");
  try {
    writeFileSync(path, panel.seal + "\n", { flag: "wx", mode: 0o600 });
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
  }
  insist(load(path) === panel.seal + "\n");
}
function file(dir, id) {
  checkDir(dir);
  return join(dir, String(reviewerId(id)) + ".json");
}
function load(path) {
  const st = lstatSync(path);
  insist(
    st.isFile() &&
      !st.isSymbolicLink() &&
      st.nlink === 1 &&
      st.size > 0 &&
      st.size <= 131072 &&
      realpathSync.native(path) === path,
  );
  return readFileSync(path, "utf8");
}
export function readBallot(dir, panel, id) {
  const raw = load(file(dir, id));
  return { raw, ballot: decode(panel, id, raw) };
}
export function writeBallot(dir, panel, b, previous) {
  const path = file(dir, b.reviewer),
    next = encode(panel, b);
  if (previous !== null) {
    const old = decode(panel, b.reviewer, previous);
    for (const [token, vote] of old.votes) insist(b.votes.get(token) === vote);
  }
  const tmp = path + "." + randomUUID() + ".tmp";
  let created = false;
  try {
    const fd = openSync(tmp, "wx", 0o600);
    created = true;
    try {
      writeFileSync(fd, next);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (previous === null) {
      // Refuse if another reviewer opened the same number while the panel was being generated.
      linkSync(tmp, path);
    } else {
      const lock = path + ".lock";
      const lockFd = openSync(lock, "wx", 0o600);
      try {
        insist(load(path) === previous);
        renameSync(tmp, path);
        created = false;
      } finally {
        closeSync(lockFd);
        unlinkSync(lock);
      }
    }
    return next;
  } finally {
    if (created) unlinkSync(tmp);
  }
}
