// `node:path` yerine geçen modül (web sürümü): tarayıcıda yollar her zaman POSIX biçimindedir.
// path-browserify, Node'un `path.posix` uygulamasının kopyasıdır (MIT). Göreli yolları çözerken Node'daki gibi
// `process.cwd()` çağırır; tarayıcıda o yoktur. Çalışma dizini burada kök (`/`) sayılır: `resolve` ve `relative`
// göreli girdileri köke göre çözer, böylece vault yolları arasındaki göreli bağlantılar Node'dakiyle aynı çıkar.

import browserPosix from "path-browserify";

type Posix = typeof import("node:path").posix;
const base = browserPosix as unknown as Posix;
const resolve: Posix["resolve"] = (...paths) => base.resolve("/", ...paths);
const relative: Posix["relative"] = (from, to) => base.relative(resolve(from), resolve(to));
const p: Posix = Object.assign(Object.create(null), base, { resolve, relative });
p.posix = p;

export const { join, dirname, basename, extname, normalize, isAbsolute, sep, delimiter, parse, format } = p;
export { resolve, relative, p as posix };
export default Object.assign({}, p, { posix: p });
