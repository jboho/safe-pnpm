const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

const { SCANNED, NATIVE, AMBIGUOUS } = require("./helpers/wrapper-cases");

const ASSETS = path.join(__dirname, "..", "assets");
// _safe_pkg_native bypasses the stubbed `command` when the shim directory
// exists, as it does where safe-pnpm's PATH shims are installed.
const PROBE_ENV = {
  ...process.env,
  _SAFE_PKG_SHIM_DIR: path.join(__dirname, "no-such-shim-dir"),
};

// Stub the two exits so nothing installs: the scan path prints "scanned" and
// the pass-through path prints "NATIVE".
const bashProbe = (cmd) =>
  spawnSync(
    "bash",
    [
      "-c",
      `_SAFE_PKG_SHARED_LOADED=1
command() { echo NATIVE; }
source "$1/_safe_pkg_shared.sh"; source "$1/pnpm-wrapper.sh"; source "$1/npm-wrapper.sh"; source "$1/yarn-wrapper.sh"
_safe_pkg_dispatch() { echo scanned; }
${cmd}`,
      "bash",
      ASSETS,
    ],
    { encoding: "utf8", env: PROBE_ENV },
  );

for (const cmd of SCANNED) {
  test(`sh wrapper scans: ${cmd}`, () => {
    assert.equal(bashProbe(cmd).stdout.trim(), "scanned");
  });
}
for (const cmd of NATIVE) {
  test(`sh wrapper passes through: ${cmd}`, () => {
    assert.equal(bashProbe(cmd).stdout.trim(), "NATIVE");
  });
}

const AMBIGUOUS_REFUSAL = /or as a package script to run/;

// The real _safe_pkg_dispatch, with the scan stubbed, so a refusal shows the
// command stopped before the scan.
const shRefusalProbe = (shell, cmd) =>
  spawnSync(
    shell,
    [
      "-c",
      `_SAFE_PKG_SHARED_LOADED=1
command() { echo NATIVE; }
source "$1/_safe_pkg_shared.sh"; source "$1/pnpm-wrapper.sh"; source "$1/yarn-wrapper.sh"
_safe_pkg_prescan() { echo scanned; return 1; }
${cmd}`,
      shell,
      ASSETS,
    ],
    { encoding: "utf8", env: PROBE_ENV },
  );

for (const cmd of AMBIGUOUS) {
  for (const shell of ["bash", "zsh"]) {
    test(`${shell} wrapper refuses: ${cmd}`, {
      skip: spawnSync(shell, ["-c", "true"]).status !== 0,
    }, () => {
      const r = shRefusalProbe(shell, cmd);
      assert.equal(r.stdout, "");
      assert.equal(r.status, 1);
      assert.match(r.stderr, AMBIGUOUS_REFUSAL);
      assert.match(r.stderr, /To run it without the safety checks: /);
    });
  }
}

// What the finder prints for each yarn command line, in a Yarn 1 project and
// in a Yarn 2+ one. "ambiguous" is refused by the wrapper.
const YARN_SUBCMD = [
  ["myscript add x", ""],
  ["myscript install", ""],
  ["build --watch", ""],
  ["workspace app add x", "add"],
  ["workspace app myscript add x", ""],
  ["dlx some-cli add button", ""],
  ["--silent add x", "add"],
  ["--cwd web add x", "add"],
  ["--emoji=false add x", "add"],
  ["--silent myscript add x", "ambiguous"],
  ["--emoji false add x", "ambiguous"],
  ["--silent global add x", "global"],
  ["global myscript add x", ""],
  ["Workspace app add x", ""],
  ["--socket myscript add x", ""],
  ["--emoji --socket false add x", "ambiguous"],
  ["--silent workspace app add x", "ambiguous"],
  ["--cwd --socket web add x", "add"],
];
const BERRY_SUBCMD = [
  ["myscript up", ""],
  ["plugin remove x", ""],
  ["workspaces foreach -A add x", "add"],
  ["workspaces foreach -A run build", ""],
  ["workspaces foreach -A myscript add x", "ambiguous"],
  ["workspaces focus a", "focus"],
  ["workspaces foreach -A --exclude=web add x", "add"],
  ["workspaces foreach -A --exclude web add x", "ambiguous"],
  ["workspaces ForEach -A myscript add x", ""],
  ["Workspaces foreach -A add x", ""],
];
const finder = (dir, line, manager = "yarn") =>
  spawnSync(
    "bash",
    [
      "-c",
      `source "$1/_safe_pkg_shared.sh"; shift; cd "$1" || exit 9; shift; m="$1"; shift; _safe_pkg_subcmd "$m" "$@"`,
      "bash",
      ASSETS,
      dir,
      manager,
      ...line.split(" "),
    ],
    { encoding: "utf8", env: { ...PROBE_ENV, HOME: dir } },
  );
for (const [kind, extra] of [
  ["Yarn 1", []],
  ["Yarn 2+", BERRY_SUBCMD],
]) {
  test(`${kind}: the finder reads a non-command first word as a script`, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "safe-pnpm-sub-"));
    try {
      const proj = path.join(dir, "proj");
      fs.mkdirSync(proj);
      fs.writeFileSync(path.join(proj, "yarn.lock"), "");
      if (kind === "Yarn 2+") {
        fs.writeFileSync(
          path.join(proj, ".yarnrc.yml"),
          "nodeLinker: node-modules\n",
        );
      }
      for (const [line, want] of [...YARN_SUBCMD, ...extra]) {
        const r = finder(proj, line);
        assert.equal(r.status, 0, r.stderr);
        assert.equal(r.stdout.trim(), want, `yarn ${line}`);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

// pnpm 10 and 12 also run a first word that is not a command as a package
// script, with the rest as its arguments; recursive, multi and m run the
// command after them in every workspace package, and pnpm 11+ `with VERSION`
// runs it under another pnpm version.
const PNPM_SUBCMD = [
  ["myscript add x", ""],
  ["myscript install", ""],
  ["dist-tag add pkg@1 next", ""],
  ["recursive add x", "add"],
  ["m install", "install"],
  ["multi myscript add x", ""],
  ["--filter app add x", "add"],
  ["--filter app myscript add x", ""],
  ["--silent add x", "add"],
  ["-r add x", "add"],
  ["--some-future-flag=value add x", "add"],
  ["--silent myscript add x", "ambiguous"],
  ["-r myscript add x", "ambiguous"],
  ["--some-future-flag value add x", "ambiguous"],
  ["with 10 install", "install"],
  ["with current add x", "add"],
  ["with 10 myscript add x", ""],
  ["Recursive add x", ""],
  ["M install", ""],
  ["With 10 install", ""],
  ["--socket myscript add x", ""],
  ["--silent --socket myscript add x", "ambiguous"],
  ["--silent with 10 install", "ambiguous"],
  ["--filter --socket app add x", "add"],
  ["with --socket 10 install", "install"],
];
test("pnpm: the finder reads a non-command first word as a script", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "safe-pnpm-sub-"));
  try {
    for (const [line, want] of PNPM_SUBCMD) {
      const r = finder(dir, line, "pnpm");
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), want, `pnpm ${line}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const fishAvailable =
  spawnSync("fish", ["--version"], { stdio: "pipe" }).status === 0;

// The finder asks _safe_pkg_dir_flag about one flag at a time, so that call
// reaches the real function; the refusals, which see every argument, are
// stubbed out like _safe_pkg_dispatch in the sh probe. The -- refusal is
// inline in each wrapper, after the finder, so reaching it also shows the
// command took the scan path.
const fishProbe = (cmd) =>
  spawnSync(
    "fish",
    [
      "-c",
      `source ${ASSETS}/_safe_pkg_prescan.fish
functions -c _safe_pkg_dir_flag _real_dir_flag
function _safe_pkg_dir_flag; test (count $argv) -eq 2; and _real_dir_flag $argv; or return 1; end
function _safe_pkg_is_global; return 1; end
function _safe_pkg_prescan; echo scanned; return 1; end
function npm; end; function yarn; end; function pnpm; end
source ${ASSETS}/pnpm-wrapper.fish; source ${ASSETS}/npm-wrapper.fish; source ${ASSETS}/yarn-wrapper.fish
${cmd}`,
    ],
    { encoding: "utf8" },
  );

// A stub yarn, npm and pnpm on PATH print NATIVE for the pass-through path.
const fishStubBin = fs.mkdtempSync(
  path.join(os.tmpdir(), "safe-pnpm-fishbin-"),
);
for (const m of ["npm", "pnpm", "yarn"]) {
  fs.writeFileSync(path.join(fishStubBin, m), "#!/bin/sh\necho NATIVE\n", {
    mode: 0o755,
  });
}
process.on("exit", () =>
  fs.rmSync(fishStubBin, { recursive: true, force: true }),
);
// The Yarn 2+ checks are stubbed to pass, so an install reaches the scan.
const fishNativeProbe = (cmd, cwd) =>
  spawnSync(
    "fish",
    [
      "-c",
      `set -gx PATH ${fishStubBin} $PATH
source ${ASSETS}/_safe_pkg_prescan.fish
function _safe_pkg_prescan; echo scanned; return 1; end
function _safe_pkg_runner_check; return 0; end
function _safe_pkg_yarn_berry_check; return 1; end
source ${ASSETS}/pnpm-wrapper.fish; source ${ASSETS}/npm-wrapper.fish; source ${ASSETS}/yarn-wrapper.fish
${cmd}`,
    ],
    { encoding: "utf8", cwd },
  );
for (const cmd of NATIVE.filter((c) => /^(yarn|pnpm) /.test(c))) {
  test(`fish wrapper passes through: ${cmd}`, { skip: !fishAvailable }, () => {
    assert.equal(fishNativeProbe(cmd).stdout.trim(), "NATIVE");
  });
}
for (const cmd of AMBIGUOUS) {
  test(`fish wrapper refuses: ${cmd}`, { skip: !fishAvailable }, () => {
    const r = fishNativeProbe(cmd);
    assert.equal(r.stdout, "");
    assert.equal(r.status, 1);
    assert.match(r.stderr, AMBIGUOUS_REFUSAL);
    assert.ok(
      r.stderr.includes(
        `To run it without the safety checks: command ${cmd.split(" ")[0]} `,
      ),
      r.stderr,
    );
  });
}

test("fish wrapper in a Yarn 2+ project", { skip: !fishAvailable }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "safe-pnpm-fberry-"));
  try {
    fs.writeFileSync(path.join(dir, "yarn.lock"), "");
    fs.writeFileSync(
      path.join(dir, ".yarnrc.yml"),
      "nodeLinker: node-modules\n",
    );
    for (const [line, want] of BERRY_SUBCMD) {
      const r = fishNativeProbe(`yarn ${line}`, dir);
      const got =
        r.stdout.trim() === "NATIVE"
          ? ""
          : AMBIGUOUS_REFUSAL.test(r.stderr)
            ? "ambiguous"
            : r.stdout.trim() === "scanned"
              ? "scanned"
              : `other: ${r.stdout}${r.stderr}`;
      assert.equal(
        got,
        want === "" || want === "ambiguous" ? want : "scanned",
        `yarn ${line}`,
      );
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

for (const cmd of SCANNED) {
  test(`fish wrapper scans: ${cmd}`, { skip: !fishAvailable }, () => {
    const r = fishProbe(cmd);
    if (cmd.split(" ").includes("--")) {
      assert.match(r.stderr, /-- is not supported through the wrapper/);
    } else {
      assert.equal(r.stdout.trim(), "scanned");
    }
  });
}
test("zsh and bash agree on every probe", {
  skip: spawnSync("zsh", ["-c", "true"]).status !== 0,
}, () => {
  for (const cmd of [...SCANNED, ...NATIVE]) {
    const script = `_SAFE_PKG_SHARED_LOADED=1
command() { echo NATIVE; }
source "$1/_safe_pkg_shared.sh"; source "$1/pnpm-wrapper.sh"; source "$1/npm-wrapper.sh"; source "$1/yarn-wrapper.sh"
_safe_pkg_dispatch() { echo scanned; }
${cmd}`;
    const z = spawnSync("zsh", ["-c", script, "zsh", ASSETS], {
      encoding: "utf8",
      env: PROBE_ENV,
    });
    assert.equal(z.stdout.trim(), bashProbe(cmd).stdout.trim(), cmd);
  }
});

// The three shell families keep their own copy of each manager's lists; fail
// if they drift apart.
const read = (f) => fs.readFileSync(path.join(ASSETS, f), "utf8");
for (const m of ["pnpm", "npm", "yarn"]) {
  test(`${m} command lists match across sh, fish and ps1`, () => {
    const sh = read("_safe_pkg_shared.sh");
    const shBlock = sh.match(new RegExp(`    ${m}\\)\\n([\\s\\S]*?)\\) ;;`))[1];
    // The value-flag lists live in _safe_pkg_valueflags, shared with the
    // runner finder; the install and native lists are in _safe_pkg_subcmd.
    const shFlags = sh.match(
      new RegExp(`\\n    ${m}(?:\\|npx)?\\) printf '%s' "([^"]*)"`),
    )[1];
    const shList = (k) =>
      k === "valueflags"
        ? shFlags.split(" ")
        : shBlock.match(new RegExp(`${k}=" ([^"]*) "`))[1].split(" ");
    const fish = read(`${m}-wrapper.fish`);
    // fish keeps its value-flag lists in _safe_pkg_valueflags too.
    const fishFlags = read("_safe_pkg_prescan.fish").match(
      new RegExp(
        `\\n        case ${m}(?: npx)?\\n            printf '%s\\\\n' ([^\\n]*)`,
      ),
    )[1];
    const fishList = (k) =>
      k === "value_flags"
        ? fishFlags.split(" ")
        : fish.match(new RegExp(`set -l ${k} ([^\\n]*)`))[1].split(" ");
    // ps1 keeps its value-flag lists in _Safe_Pkg_Valueflags too.
    const ps = read(`${m}-wrapper.ps1`);
    const psShared = read("_safe_pkg_shared.ps1").split(
      "function _Safe_Pkg_Valueflags",
    )[1];
    const psList = (k) =>
      [
        ...(k === "valueFlags"
          ? psShared.match(new RegExp(`\\n        ${m} = @\\(([^)]*)\\)`))
          : ps.match(new RegExp(`\\$${k} = @\\(([^)]*)\\)`)))[1].matchAll(
          /'([^']*)'/g,
        ),
      ].map((x) => x[1]);
    for (const [k, fk, pk] of [
      ["install", "install_cmds", "installCmds"],
      ["native", "native_cmds", "nativeCmds"],
      ["valueflags", "value_flags", "valueFlags"],
    ]) {
      assert.deepEqual(fishList(fk), shList(k), `${m} fish ${k}`);
      assert.deepEqual(psList(pk), shList(k), `${m} ps1 ${k}`);
    }
  });
}
