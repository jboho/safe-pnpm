#!/usr/bin/env node
// Checks the project's registry config in the sandbox before the npm, pnpm or
// Yarn 1 fetch phase, which has the registry token. A project file could
// otherwise point a registry or proxy the user never chose at that token, or
// write it into a path with ${VAR}. Registry, proxy and TLS settings must
// match the user's npmrc; ${VAR} and lines this reader cannot follow refuse.
//
// Usage: node npmrc-check.js <npm|pnpm|yarn> <sandbox> <project> <user npmrc>
//   <sandbox> holds the copies the containers read; <project> is the folder
//   to name in messages.
// Prints "ok", or "refuse" and the reason on the next line. Exit 0 means the
// answer is complete; anything else must be read as a refusal.
"use strict";
const fs = require("fs");
const path = require("path");

const FILES = {
  npm: [".npmrc"],
  pnpm: [".npmrc", "pnpm-workspace.yaml"],
  yarn: [".npmrc", ".yarnrc"],
};
const PUBLIC = new Set(["https://registry.npmjs.org", "https://registry.yarnpkg.com"]);
// Setting names lowercased without - and _, and the spelling messages use.
const NET = {
  registry: "registry",
  proxy: "proxy",
  httpproxy: "http-proxy",
  httpsproxy: "https-proxy",
  strictssl: "strict-ssl",
  ca: "ca",
  cafile: "cafile",
};
const YAML_NET = new Set([...Object.keys(NET), "pnprserver"]);
const YAML_MAPS = new Set(["registries", "namedregistries"]);
// .npmrc settings that make npm, or pnpm before 11, read another settings
// file, which this check never sees.
const LOADS = new Set(["globalconfig", "userconfig", "prefix"]);
// Yarn 1 command-line flags a .yarnrc can set, and why each is refused.
const YARN_FLAGS = {
  useyarnrc: ["use-yarnrc", "which makes Yarn read settings from another file that this check does not read"],
  har: ["har", "which makes Yarn save every request, with the registry token, to a file the build phase can read"],
};

class Refusal {
  constructor(reason) {
    this.reason = reason;
  }
}

// ini splits on any run of CR and LF; npm, pnpm and Yarn 1 all read .npmrc
// with it.
const lines = (text) => text.split(/\r\n|\r|\n/);
const squash = (s) => s.toLowerCase().replace(/[-_]/g, "");
const shown = (s) => String(s).replace(/[^ -~]/g, "?");
const blank = (l) => /^\s*$/.test(l) || /^\s*[;#]/.test(l);
// Backslash escapes and characters that end a line in some readers but not
// others: this reader does not follow them.
const odd = (l) => /[\0-\x08\x0a-\x1f\x7f\u2028\u2029\\]/.test(l);

function read(f) {
  try {
    return fs.readFileSync(f, "utf8");
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "EISDIR") return null;
    throw e;
  }
}

// A URL with its scheme and host lowercased, any user:password dropped, and
// no trailing slash.
function norm(v) {
  const m = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.exec(v);
  if (m) {
    let a = v.slice(m[0].length);
    let r = "";
    const k = a.search(/[/\\?#]/);
    if (k >= 0) {
      r = a.slice(k);
      a = a.slice(0, k);
    }
    v = (m[0] + a.replace(/.*@/s, "")).toLowerCase() + r;
  }
  return v.replace(/\/+$/, "");
}

// ini's unsafe(): a quoted value is JSON (after dropping single quotes), and
// an unquoted one ends at the first ; or #. Backslashes never get here.
function unq(s) {
  s = s.trim();
  if (s.length > 0 && ((s[0] === '"' && s.endsWith('"')) || (s[0] === "'" && s.endsWith("'")))) {
    if (s[0] === "'") s = s.slice(1, -1);
    try {
      s = JSON.parse(s);
    } catch {
      return s;
    }
    return typeof s === "string" ? s : null;
  }
  const k = s.search(/[;#]/);
  return (k < 0 ? s : s.slice(0, k)).trim();
}

// key=value as ini reads it, or null. The key keeps any scope or //host/
// prefix, lowercased, with the setting's name spelled as NET has it.
// { bad } is a key or value ini reads as JSON other than a string;
// { load } names a LOADS setting.
function iniPair(l) {
  const m = /^([^=]+)(=(.*))?$/s.exec(l);
  if (!m) return null;
  let k = unq(m[1]);
  const v = m[2] ? unq(m[3]) : "true";
  if (k === null || v === null) return { bad: true };
  if (k.length > 2 && k.endsWith("[]")) k = k.slice(0, -2);
  const i = k.lastIndexOf(":");
  const sq = squash(k.slice(i + 1));
  if (LOADS.has(sq)) return { load: sq };
  const name = NET[sq];
  if (!name) return { key: null };
  return { key: k.slice(0, i + 1).toLowerCase() + name, value: v };
}

// The //host[:port][/path] of a //host/path/:_authToken or :_auth line, host
// lowercased, no trailing slash; or null. npm sends that token to a registry
// at the same host and port whose path is under that path.
function authScope(l) {
  const m = /^([^=]+)=/.exec(l);
  const k = m && unq(m[1]);
  const a = k && /^\/\/([^/]+)(.*?)\/*:_auth(Token)?$/.exec(k);
  return a ? `//${a[1].toLowerCase()}${a[2]}` : null;
}

function userConfig(f) {
  const text = read(f) ?? "";
  const same = new Set();
  const vals = new Map();
  const auth = [];
  for (const l of lines(text)) {
    if (blank(l)) continue;
    same.add(l.trim());
    const a = odd(l) ? null : authScope(l);
    if (a) auth.push(a);
    const p = iniPair(l);
    if (!p || p.bad || !p.key) continue;
    if (!vals.has(p.key)) vals.set(p.key, new Set());
    vals.get(p.key).add(norm(p.value));
  }
  const registries = new Set(PUBLIC);
  for (const [k, vs] of vals) {
    if (k === "registry" || k.endsWith(":registry")) for (const v of vs) registries.add(v);
  }
  return { same, vals, registries, auth };
}

// pnpm and npm read proxy and http-proxy as one setting.
const family = (key) => (key === "http-proxy" ? ["proxy", "http-proxy"] : key === "proxy" ? ["proxy", "http-proxy"] : [key]);

// The reason a project setting cannot stay, or "".
//   key: the name to show; hint: the ~/.npmrc key that would allow it, if any;
//   cmp: the ~/.npmrc key to compare with; registry: compare with every registry.
function mismatch(user, userRc, proj, { key, hint, cmp, registry }, raw) {
  const v = norm(raw);
  if (registry) {
    if (user.registries.has(v)) return "";
    // https only: the auth line names no scheme, so http would send the token
    // in clear text.
    const rest = v.startsWith("https://") ? v.slice("https:".length) : null;
    if (rest && user.auth.some((a) => rest === a || rest.startsWith(`${a}/`))) return "";
    const add = hint
      ? `add ${shown(hint)}=${shown(v)} to ${userRc}`
      : `list it as a registry in ${userRc} (for example @scope:registry=${shown(v)})`;
    return `${proj} sets ${shown(key)} to ${shown(v)}, which is not a registry in ${userRc}. The fetch phase has the registry token, and the package manager could send it to a server the project picked. If you trust that server, ${add} and run the command again.`;
  }
  if (cmp === "strict-ssl" && v === "true") return "";
  for (const k of family(cmp)) if (user.vals.get(k)?.has(v)) return "";
  return `${proj} sets ${shown(key)} to ${shown(v)}, which is not the value in ${userRc}. The fetch phase has the registry token, and the package manager could send it through a proxy, or trust a certificate, that the project picked. If you trust it, add ${shown(hint)}=${shown(v)} to ${userRc} and run the command again.`;
}

const unreadable = (proj, n, how) =>
  new Refusal(
    `${proj} has a line the wrapper cannot read safely (line ${n}). The fetch phase has the registry token, so the wrapper checks the registry, proxy and certificate settings first: ${how}, and run the command again.`,
  );

function envRef(proj, n, userRc, npmrc) {
  const fix = npmrc ? `Remove it, or put the same line in ${userRc} if you trust it,` : "Remove it";
  return new Refusal(
    `${proj} line ${n} refers to an environment variable with \${...}. The package manager fills it in while the fetch phase has the registry token, so the project could send the token to a server or write it into a file name. ${fix} and run the command again.`,
  );
}

function checkNpmrc(text, proj, user, userRc) {
  const how = "write it as key=value on one line, without backslash escapes or [sections]";
  const ls = lines(text);
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i];
    if (blank(l) || user.same.has(l.trim())) continue;
    if (odd(l) || l.trim().startsWith("[")) throw unreadable(proj, i + 1, how);
    if (l.includes("${")) throw envRef(proj, i + 1, userRc, true);
    const p = iniPair(l);
    if (!p) continue;
    if (p.bad) throw unreadable(proj, i + 1, how);
    if (p.load) {
      throw new Refusal(
        `${proj} sets ${p.load} (line ${i + 1}), which makes the package manager read settings from another file that this check does not read. The fetch phase has the registry token. Remove it and run the command again.`,
      );
    }
    if (!p.key) continue;
    const registry = p.key.endsWith("registry");
    const why = mismatch(user, userRc, proj, { key: p.key, hint: p.key, cmp: p.key, registry }, p.value);
    if (why) throw new Refusal(why);
  }
}

// Yarn 1 reads .yarnrc with its lockfile parser: key value, "key" "value",
// key: value; indented lines nest. It passes --[command.]flag keys to its
// option parser. It does not fill in ${VAR} there.
function checkYarnrc(text, proj, user, userRc) {
  const how = 'write it as key "value" at the start of the line, without backslash escapes or nesting';
  const ls = lines(text);
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i];
    const t = l.trim();
    if (t === "" || t.startsWith("#")) continue;
    const bad = () => unreadable(proj, i + 1, how);
    if (odd(l) || /^\s/.test(l)) throw bad();
    let k;
    let rest;
    if (l[0] === '"') {
      const e = l.indexOf('"', 1);
      if (e < 0) throw bad();
      k = l.slice(1, e);
      rest = l.slice(e + 1);
    } else {
      const m = /^[^\s:,"]+/.exec(l);
      if (!m) throw bad();
      k = m[0];
      rest = l.slice(k.length);
    }
    rest = rest.replace(/^[ \t]+/, "");
    if (rest.startsWith(",")) throw bad();
    if (rest.startsWith(":")) rest = rest.slice(1).replace(/^[ \t]+/, "");
    if (k.startsWith("--")) {
      if (k.includes("=")) throw bad();
      k = k.slice(2);
      const dot = k.indexOf(".");
      if (dot >= 0) k = k.slice(dot + 1);
      const flag = YARN_FLAGS[squash(k)];
      if (flag) {
        throw new Refusal(
          `${proj} sets --${flag[0]} (line ${i + 1}), ${flag[1]}. The fetch phase has the registry token. Remove it and run the command again.`,
        );
      }
    }
    const c = k.lastIndexOf(":");
    const name = NET[squash(k.slice(c + 1))];
    if (!name || rest === "" || rest.startsWith("#")) continue;
    let v;
    if (rest[0] === '"') {
      const e = rest.indexOf('"', 1);
      if (e < 0 || !/^(\s+#.*)?\s*$/.test(rest.slice(e + 1))) throw bad();
      v = rest.slice(1, e);
    } else {
      v = rest.replace(/\s+#.*$/, "").trim();
    }
    const key = k.slice(0, c + 1).toLowerCase() + name;
    const why = mismatch(user, userRc, proj, { key, hint: key, cmp: key, registry: name === "registry" }, v);
    if (why) throw new Refusal(why);
  }
}

// pnpm-workspace.yaml: only the layout pnpm's own docs use is read. pnpm 11
// fills in ${VAR} in most settings, and in keys.
function checkYaml(text, proj, user, userRc) {
  const how =
    "write each top-level setting as key: value on one line, with no quotes around the key, anchors, aliases, tags, braces, escapes or multi-line text";
  const ls = lines(text);
  for (let i = 0; i < ls.length; i++) {
    if (odd(ls[i].replace(/\t/g, " "))) throw unreadable(proj, i + 1, how);
    if (ls[i].includes("${")) throw envRef(proj, i + 1, userRc, false);
  }
  const val = (s, n) => {
    s = s.replace(/^[ \t]+/, "");
    const q = s[0];
    let v;
    if (q === '"' || q === "'") {
      const k = s.indexOf(q, 1);
      if (k < 0 || !/^([ \t]+#.*)?[ \t]*$/.test(s.slice(k + 1))) throw unreadable(proj, n, how);
      v = s.slice(1, k);
    } else {
      if (s === "" || "-?:,[]{}#&*!|>%@`".includes(q)) throw unreadable(proj, n, how);
      v = s.replace(/[ \t]#.*/s, "").replace(/[ \t]+$/, "");
      if (v.includes(": ") || v.endsWith(":")) throw unreadable(proj, n, how);
    }
    if (/[^!-~]/.test(v)) throw unreadable(proj, n, how);
    return v;
  };
  let started = false;
  let map = null; // the registries or namedRegistries key being read
  let i1 = 0;
  let chk = -1; // a line indented past this continues the value on line chkn
  let chkn = 0;
  for (let i = 0; i < ls.length; i++) {
    const n = i + 1;
    const l = ls[i];
    if (/^[ \t]*$/.test(l)) continue;
    const ind = /^ */.exec(l)[0].length;
    const line = l.slice(ind);
    if (line.startsWith("\t")) throw unreadable(proj, n, how);
    if (chk >= 0) {
      if (ind > chk) throw unreadable(proj, chkn, how);
      chk = -1;
    }
    if (line.startsWith("#")) continue;
    if (!started) {
      if (ind !== 0) throw unreadable(proj, n, how);
      started = true;
      if (line === "---") continue;
    }
    if (ind === 0) {
      map = null;
      const m = /^([A-Za-z][A-Za-z0-9_-]*)[ \t]*:(?=[ \t]|$)/.exec(line);
      if (!m) throw unreadable(proj, n, how);
      const key = m[1];
      const rest = line.slice(m[0].length);
      const sq = squash(key);
      if (sq === "configbyuri") {
        throw new Refusal(
          `${proj} sets configByUri (line ${n}), which the wrapper does not support: it sets credentials and certificates for each registry while the fetch phase has the registry token. Put registry settings in ${userRc} and run the command again.`,
        );
      }
      if (YAML_MAPS.has(sq)) {
        if (!/^([ \t]+#.*)?[ \t]*$/.test(rest)) throw unreadable(proj, n, how);
        map = key;
        i1 = 0;
      } else if (YAML_NET.has(sq)) {
        const v = val(rest, n);
        const registry = sq === "registry" || sq === "pnprserver";
        const cmp = registry ? "" : NET[sq];
        const hint = sq === "httpproxy" ? "proxy" : sq === "pnprserver" ? "" : NET[sq];
        const why = mismatch(user, userRc, proj, { key, hint, cmp, registry }, v);
        if (why) throw new Refusal(why);
        chk = 0;
        chkn = n;
      }
      continue;
    }
    if (map === null) continue;
    if (!i1) i1 = ind;
    if (ind !== i1) throw unreadable(proj, n, how);
    const m = /^("[^"]*"|'[^']*'|[A-Za-z0-9@][A-Za-z0-9@/._-]*)[ \t]*:(?=[ \t]|$)/.exec(line);
    if (!m) throw unreadable(proj, n, how);
    const name = m[1].replace(/^["']|["']$/g, "");
    if (name === "" || /[^!-~]/.test(name)) throw unreadable(proj, n, how);
    const v = val(line.slice(m[0].length), n);
    let hint = "";
    if (squash(map) === "registries") hint = name === "default" ? "registry" : name.startsWith("@") ? `${name}:registry` : "";
    const why = mismatch(user, userRc, proj, { key: `${map}.${name}`, hint, registry: true }, v);
    if (why) throw new Refusal(why);
    chk = i1;
    chkn = n;
  }
}

// Two different files must never read as one (that skips the check), so a
// filesystem without file ids answers no.
function sameFile(a, b) {
  try {
    const x = fs.statSync(a, { bigint: true });
    const y = fs.statSync(b, { bigint: true });
    return x.ino !== 0n && x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
}

function check(manager, dir, project, userRc) {
  const user = userConfig(userRc);
  const readers = { ".npmrc": checkNpmrc, ".yarnrc": checkYarnrc, "pnpm-workspace.yaml": checkYaml };
  for (const f of FILES[manager]) {
    if (f === ".npmrc" && sameFile(path.join(project, f), userRc)) continue;
    const text = read(path.join(dir, f));
    if (text === null) continue;
    readers[f](text, path.join(project, f), user, userRc);
  }
}

function main(argv) {
  if (
    argv.length !== 4 ||
    !Object.prototype.hasOwnProperty.call(FILES, argv[0]) ||
    argv.some((a) => a === "")
  ) {
    process.stderr.write("usage: npmrc-check.js npm|pnpm|yarn <sandbox> <project> <user npmrc>\n");
    process.exit(2);
  }
  let out = "ok";
  try {
    check(...argv);
  } catch (e) {
    const reason = e instanceof Refusal ? e.reason : `the registry settings check failed: ${e?.message ?? e}`;
    out = `refuse\n${reason.replace(/[\0-\x1f\x7f\u2028\u2029]/g, "?")}`;
  }
  process.stdout.write(`${out}\n`);
}

if (require.main === module) main(process.argv.slice(2));
