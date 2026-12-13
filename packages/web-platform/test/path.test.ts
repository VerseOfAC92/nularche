// Web sürümünün `node:path` yerine geçen modülü: Node'un path.posix'i ile aynı sonuçları verir ve `process`'e dokunmaz.

import assert from "node:assert/strict";
import nodePath from "node:path";
import test from "node:test";
import path, { relative, resolve } from "../src/path.ts";

test("göreli yollar tarayıcıda process.cwd() olmadan çözülür", () => {
  const saved = globalThis.process.cwd;
  globalThis.process.cwd = () => {
    throw new Error("process.cwd çağrıldı");
  };
  try {
    assert.equal(relative("Toplantilar/Not", "Attachments/a.webm"), "../../Attachments/a.webm");
    assert.equal(path.posix.relative(path.posix.dirname("Toplantilar/Not/Dokum.md"), "Attachments/a.webm"), "../../Attachments/a.webm");
    assert.equal(relative("", "Attachments/a.webm"), "Attachments/a.webm");
    assert.equal(resolve("a", "../b"), "/b");
  } finally {
    globalThis.process.cwd = saved;
  }
  for (const [from, to] of [["a/b", "a/c/d"], ["x", "x"], ["a/b/c", "d"]]) assert.equal(relative(from, to), nodePath.posix.relative(from, to));
});
