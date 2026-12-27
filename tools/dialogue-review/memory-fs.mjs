// Private worker adapter for the harness's disposable files. It has no OS write operations.
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";

const parent = resolve(tmpdir());
const dirs = new Map(),
  files = new Map();
let ino = 0,
  created = 0,
  closed = 0,
  current;
function fail(code) {
  throw Object.assign(Error("Invalid in-memory operation"), { code });
}
function entry(dir = false, data = "") {
  return {
    data,
    stat: {
      dev: 1,
      ino: ++ino,
      isSymbolicLink: () => false,
      isFile: () => !dir,
      isDirectory: () => dir,
      get size() {
        return Buffer.byteLength(data);
      },
      mtimeMs: 1,
      ctimeMs: 1,
    },
    update(value) {
      data = this.data = value;
    },
  };
}
for (let d = parent; ; d = dirname(d)) {
  dirs.set(d, entry(true));
  if (d === dirname(d)) break;
}
function file(path) {
  if (!current || dirname(path) !== current) fail("EINVAL");
  const v = files.get(path);
  if (!v) fail("ENOENT");
  return v;
}
function create(path, contents = "") {
  if (!current || dirname(path) !== current) fail("EINVAL");
  if (files.has(path)) fail("EEXIST");
  const v = entry(false, contents);
  files.set(path, v);
  return v;
}
export async function mkdtemp(prefix) {
  if (current || prefix !== join(parent, "whitelily-companion-")) fail("EINVAL");
  current = prefix + randomUUID();
  dirs.set(current, entry(true));
  created++;
  return current;
}
export async function mkdir(path) {
  if (!current || current !== path) fail("EEXIST");
}
export async function lstat(path) {
  return (dirs.get(path) ?? file(path)).stat;
}
export async function realpath(path) {
  await lstat(path);
  return path;
}
export async function open(path, flags) {
  if (flags !== "wx" && flags !== "r") fail("EINVAL");
  const v = flags === "wx" ? create(path) : file(path);
  return {
    stat: async () => v.stat,
    readFile: async () => v.data,
    writeFile: async (value) => {
      if (flags !== "wx") fail("EINVAL");
      v.update(value);
    },
    sync: async () => {},
    close: async () => {},
  };
}
export async function readFile(path) {
  return file(path).data;
}
export async function writeFile(path, value) {
  create(path, value);
}
export async function rename(from, to) {
  if (dirname(to) !== current) fail("EINVAL");
  files.set(to, file(from));
  files.delete(from);
}
export async function link(from, to) {
  if (dirname(to) !== current || files.has(to)) fail("EEXIST");
  files.set(to, file(from));
}
export async function rm(path, options) {
  if (current && path === current && options?.recursive) {
    files.clear();
    dirs.delete(current);
    current = undefined;
    closed++;
    return;
  }
  if (!current || dirname(path) !== current) fail("EINVAL");
  files.delete(path);
}
export function finished(n) {
  return !current && !files.size && created === n && closed === n;
}
