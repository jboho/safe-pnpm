const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { startOsvStub } = require("./helpers/osv-stub");
const {
  ROOTLESS_DOCKER,
  PODMAN_CLI,
  PODMAN_CLI_NOT_ROOTLESS,
  ROOTFUL_DOCKER_HOST_TRUE,
  UNREADABLE,
  infoStubSh,
} = require("./helpers/docker-info-stub");

const ASSETS_DIR = path.join(__dirname, "..", "assets");

const LOCKFILES = {
  npm: "package-lock.json",
  pnpm: "pnpm-lock.yaml",
  yarn: "yarn.lock",
};

// Minimal lockfiles in the format each manager in the image writes, resolving
// a single package at 1.0.0.
const LOCK_WITH = {
  npm: (name) =>
    JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { name: "fixture" },
        [`node_modules/${name}`]: {
          version: "1.0.0",
          resolved: `https://registry.npmjs.org/${name}/-/${name}-1.0.0.tgz`,
        },
      },
    }),
  pnpm: (name) =>
    `lockfileVersion: '9.0'\n\npackages:\n\n  ${name}@1.0.0:\n    resolution: {integrity: sha512-stub}\n`,
  yarn: (name) =>
    `# yarn lockfile v1\n\n\n${name}@^1.0.0:\n  version "1.0.0"\n  resolved "https://registry.yarnpkg.com/${name}/-/${name}-1.0.0.tgz"\n`,
};

let osv;
before(async () => {
  osv = await startOsvStub();
});
after(() => osv.stop());

const shellAvailable = (sh) =>
  spawnSync(sh, ["--version"], { stdio: "pipe" }).status === 0;
const SHELLS = [
  { shell: "bash", ext: "sh", available: true },
  { shell: "zsh", ext: "sh", available: shellAvailable("zsh") },
  { shell: "fish", ext: "fish", available: shellAvailable("fish") },
];

// Drives a manager wrapper with a stub `docker` on PATH so the two-phase
// orchestration can be inspected without a real daemon or image. The stub
// records each `docker run` invocation and snapshots the sandbox .npmrc at the
// moment of each run, letting us assert exactly what each phase sees.
//
// opts.shell     — shell that sources the wrapper (default bash); fish takes
//                  the .fish wrapper as wrapperFile
// opts.workspace — add a pnpm-workspace.yaml and member packages/a
// opts.members   — more member folder names under packages/; phase 1 gives
//                  each one a node_modules
// opts.unreadable — a project file (relative path) to chmod 000
// opts.phase2   — bash run by the stub during phase 2, with $src = the /app
//                  mount; stands in for an untrusted build script
// opts.phase1Lock — lockfile contents phase 1 writes (default a placeholder)
// opts.osvApi    — install the malware scanner and point it at this OSV API;
//                  without it the scanner is absent
// opts.osvStrict — set SAFE_PNPM_OSV_STRICT=1
// opts.noLinkCheck — leave link-check.js out of the fake ~/.safe-pnpm
// opts.emptyId   — put an `id` on PATH that prints nothing, like a shadowed one
// opts.dockerInfo — canned answers for the `docker info --format` rootless
//                  queries (see helpers/docker-info-stub.js); default exits 0
//                  with no output
// opts.mac       — put a `uname` on PATH that reports Darwin arm64
// opts.pnpmArch  — install pnpm-arch.js in the fake ~/.safe-pnpm
// opts.hostSpecs — install host-specs.js in the fake ~/.safe-pnpm
// opts.pkg       — the project's package.json text (default a minimal one)
// opts.phase1Pkg — bash run by the stub in phase 1 instead of its default
//                  package.json rewrite, with $src = the /app mount
// opts.homeNpmrc — contents of the user's ~/.npmrc (default none)
// opts.env       — extra environment for the wrapper (e.g. NPM_TOKEN: "")
// opts.errexit   — false runs bash and zsh without set -e, as an
//                  interactive shell does
function runWrapper(manager, wrapperFile, opts = {}) {
  const shell = opts.shell ?? "bash";
  const lockfile = LOCKFILES[manager];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "safe-two-phase-"));
  const bin = path.join(root, "bin");
  const proj = path.join(root, "proj");
  const log = path.join(root, "log");
  fs.mkdirSync(bin);
  fs.mkdirSync(proj);
  fs.mkdirSync(log);
  if (opts.phase1Lock !== undefined) {
    fs.writeFileSync(path.join(log, "phase1-lock"), opts.phase1Lock);
  }
  fs.mkdirSync(path.join(root, ".safe-pnpm"));
  fs.copyFileSync(
    path.join(ASSETS_DIR, "npmrc-check.js"),
    path.join(root, ".safe-pnpm", "npmrc-check.js"),
  );
  if (!opts.noLinkCheck) {
    fs.copyFileSync(
      path.join(ASSETS_DIR, "link-check.js"),
      path.join(root, ".safe-pnpm", "link-check.js"),
    );
  }
  if (opts.osvApi) {
    fs.copyFileSync(
      path.join(ASSETS_DIR, "malware-scan.js"),
      path.join(root, ".safe-pnpm", "malware-scan.js"),
    );
  }
  if (opts.pnpmArch) {
    fs.copyFileSync(
      path.join(ASSETS_DIR, "pnpm-arch.js"),
      path.join(root, ".safe-pnpm", "pnpm-arch.js"),
    );
  }
  if (opts.hostSpecs) {
    fs.copyFileSync(
      path.join(ASSETS_DIR, "host-specs.js"),
      path.join(root, ".safe-pnpm", "host-specs.js"),
    );
  }
  if (opts.mac) {
    fs.writeFileSync(
      path.join(bin, "uname"),
      '#!/bin/sh\nif [ "$1" = -m ]; then echo arm64; else echo Darwin; fi\n',
      { mode: 0o755 },
    );
  }

  fs.writeFileSync(
    path.join(proj, "package.json"),
    opts.pkg ??
      JSON.stringify({ name: "fixture", version: "1.0.0", private: true }),
  );
  // .npmrc mixes a credential line with ordinary config; only the credential
  // must be stripped before the build phase. The scope registry is the public
  // one, so npmrc-check.js passes it with no ~/.npmrc.
  fs.writeFileSync(
    path.join(proj, ".npmrc"),
    [
      "@acme:registry=https://registry.npmjs.org/",
      "//registry.acme.example/:_authToken=SECRET-TOKEN-VALUE",
      "node-linker=hoisted",
      "",
    ].join("\n"),
  );
  if (opts.homeNpmrc !== undefined) {
    fs.writeFileSync(path.join(root, ".npmrc"), opts.homeNpmrc);
  }
  if (opts.emptyId) {
    fs.writeFileSync(path.join(bin, "id"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  }
  if (opts.workspace) {
    fs.writeFileSync(
      path.join(proj, "pnpm-workspace.yaml"),
      "packages:\n  - packages/*\n",
    );
    fs.mkdirSync(path.join(proj, "packages", "a"), { recursive: true });
    fs.writeFileSync(
      path.join(proj, "packages", "a", "package.json"),
      JSON.stringify({ name: "a", version: "1.0.0" }),
    );
    for (const [i, m] of (opts.members ?? []).entries()) {
      fs.mkdirSync(path.join(proj, "packages", m));
      fs.writeFileSync(
        path.join(proj, "packages", m, "package.json"),
        JSON.stringify({ name: `m${i}`, version: "1.0.0" }),
      );
    }
  }
  if (opts.unreadable) fs.chmodSync(path.join(proj, opts.unreadable), 0o000);

  const stub = `#!/usr/bin/env bash
cmd="$1"
${infoStubSh(opts.dockerInfo)}
if [ "$cmd" != "run" ]; then exit 0; fi

# Find the host side of the -v SRC:/app mount.
src=""
prev=""
for a in "$@"; do
  case "$prev" in -v) src="\${a%%:/app}" ;; esac
  prev="$a"
done

n=1
[ -f "${log}/count" ] && n=$(( $(cat "${log}/count") + 1 ))
echo "$n" > "${log}/count"

# Record the full invocation and the .npmrc visible to this run.
echo "$@" > "${log}/run$n.args"
[ -f "$src/.npmrc" ] && cp "$src/.npmrc" "${log}/run$n.npmrc" || : > "${log}/run$n.npmrc"
[ -f "$src/.safe-home/.npmrc" ] && cp "$src/.safe-home/.npmrc" "${log}/run$n.home"
cp "$src/package.json" "${log}/run$n.pkg"
[ -f "$src/pnpm-workspace.yaml" ] && cp "$src/pnpm-workspace.yaml" "${log}/run$n.ws"

# Phase 1 populates node_modules and rewrites the manifest, as a real
# resolving install would, so the copy-back has something to move.
if [ "$n" = "1" ]; then
  mkdir -p "$src/node_modules/dep"
  echo "module.exports=1" > "$src/node_modules/dep/index.js"
  ${opts.phase1Pkg ?? `echo '{"name":"fixture","version":"1.0.0","private":true,"dependencies":{"added-by-sandbox":"1.0.0"}}' > "$src/package.json"`}
  if [ -f "${log}/phase1-lock" ]; then
    cp "${log}/phase1-lock" "$src/${lockfile}"
  else
    echo "resolved-by-phase-1" > "$src/${lockfile}"
  fi
  if [ -d "$src/packages/a" ]; then
    echo '{"name":"a","version":"1.0.0","dependencies":{"member-dep":"1.0.0"}}' > "$src/packages/a/package.json"
    mkdir -p "$src/packages/a/node_modules/member-dep"
    echo "module.exports=1" > "$src/packages/a/node_modules/member-dep/index.js"
  fi
  ${
    opts.members
      ? `for d in "$src"/packages/*/; do
    [ -f "$d/package.json" ] || continue
    mkdir -p "$d/node_modules/member-dep"
    echo "module.exports=1" > "$d/node_modules/member-dep/index.js"
  done`
      : ""
  }
fi
if [ "$n" = "2" ]; then
${opts.phase2 ?? ":"}
fi
exit 0
`;
  const dockerPath = path.join(bin, "docker");
  fs.writeFileSync(dockerPath, stub);
  fs.chmodSync(dockerPath, 0o755);

  const script =
    shell === "fish"
      ? `
source "${path.join(ASSETS_DIR, "_safe_pkg_prescan.fish")}"
source "${path.join(ASSETS_DIR, wrapperFile)}"
cd "${proj}"
${manager} install </dev/null >/dev/null 2>"${log}/stderr"
`
      : `
${opts.errexit === false ? "" : "set -e"}
source "${path.join(ASSETS_DIR, "_safe_pkg_shared.sh")}"
source "${path.join(ASSETS_DIR, wrapperFile)}"
cd "${proj}"
${manager} install </dev/null >/dev/null 2>"${log}/stderr"
`;
  const r = spawnSync(shell, ["-c", script], {
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      HOME: root, // keep the prescan from finding a real ~/.safe-pnpm
      NPM_TOKEN: "SECRET-TOKEN-VALUE",
      NODE_AUTH_TOKEN: "SECRET-TOKEN-VALUE",
      SAFE_PNPM_OSV_API: opts.osvApi ?? "",
      SAFE_PNPM_OSV_STRICT: opts.osvStrict ? "1" : "",
      // npm sets this for `npm test`, pointing at the real ~/.npmrc.
      npm_config_userconfig: "",
      NPM_CONFIG_USERCONFIG: "",
      ...opts.env,
    },
    stdio: "pipe",
  });

  // The stub writes `count` on its first run, so no file means no docker run.
  const countFile = path.join(log, "count");
  const runCount = fs.existsSync(countFile)
    ? Number(fs.readFileSync(countFile, "utf8").trim())
    : 0;
  const read = (f) => fs.readFileSync(path.join(log, f), "utf8");
  return { root, proj, log, runCount, read, status: r.status, procStderr: r.stderr.toString() };
}

for (const [manager, wrapperFile] of [
  ["npm", "npm-wrapper.sh"],
  ["pnpm", "pnpm-wrapper.sh"],
  ["yarn", "yarn-wrapper.sh"],
]) {
  test(`${manager}: runs exactly two docker phases`, () => {
    const { runCount } = runWrapper(manager, wrapperFile);
    assert.equal(runCount, 2, "expected a fetch phase and a build phase");
  });

  test(`${manager}: phase 1 fetches with token + --ignore-scripts, no --network none`, () => {
    const { read } = runWrapper(manager, wrapperFile);
    const p1 = read("run1.args");
    assert.match(
      p1,
      /--ignore-scripts/,
      "fetch must disable lifecycle scripts",
    );
    assert.match(p1, /-e NPM_TOKEN/, "fetch may carry the registry token");
    assert.doesNotMatch(p1, /--network none/, "fetch needs network");
  });

  test(`${manager}: phase 2 builds with no token and --network none`, () => {
    const { read } = runWrapper(manager, wrapperFile);
    const p2 = read("run2.args");
    assert.match(
      p2,
      /--network none/,
      "build phase must be offline by default",
    );
    assert.doesNotMatch(
      p2,
      /-e NPM_TOKEN/,
      "build phase must not carry the token",
    );
    assert.doesNotMatch(
      p2,
      /-e NODE_AUTH_TOKEN/,
      "build phase must not carry the token",
    );
  });

  test(`${manager}: registry credentials are stripped before the build phase`, () => {
    const { read } = runWrapper(manager, wrapperFile);
    const p1npmrc = read("run1.npmrc");
    const p2npmrc = read("run2.npmrc");
    assert.match(
      p1npmrc,
      /_authToken=SECRET-TOKEN-VALUE/,
      "fetch may see auth",
    );
    assert.doesNotMatch(
      p2npmrc,
      /SECRET-TOKEN-VALUE/,
      "build must not see auth",
    );
    assert.match(
      p2npmrc,
      /node-linker=hoisted/,
      "non-auth config is preserved",
    );
    assert.match(p2npmrc, /@acme:registry=/, "registry config is preserved");
  });

  test(`${manager}: node_modules is copied back to the project`, () => {
    const { proj } = runWrapper(manager, wrapperFile);
    assert.ok(
      fs.existsSync(path.join(proj, "node_modules", "dep", "index.js")),
      "installed tree must land in the project",
    );
  });

  test(`${manager}: a rewritten package.json is copied back to the project`, () => {
    const { proj } = runWrapper(manager, wrapperFile);
    const pkg = fs.readFileSync(path.join(proj, "package.json"), "utf8");
    assert.match(
      pkg,
      /added-by-sandbox/,
      "add/remove manifest changes must land in the project",
    );
  });
}

// The container never sees the host's ~/.npmrc, and pnpm 11 ignores env vars
// in the project .npmrc's credentials, so the user-level auth lines for a
// forwarded token are copied into the fetch phase.
const HOME_NPMRC = [
  "@acme:registry=https://registry.acme.example/",
  `//registry.acme.example/:_authToken=\${NODE_AUTH_TOKEN}`,
  `//npm.other.example/:_authToken = \${NPM_TOKEN}`,
  "//registry.npmjs.org/:_authToken=npm_LITERAL-HOME-TOKEN",
  `//unset.example/:_authToken=\${SOME_OTHER_TOKEN}`,
  "",
].join("\n");
const USERCONFIG_FLAG = "-e NPM_CONFIG_USERCONFIG=/app/.safe-home/.npmrc";

for (const { shell, ext, available } of SHELLS) {
  for (const manager of ["npm", "pnpm", "yarn"]) {
    const wrapperFile = `${manager}-wrapper.${ext}`;
    test(`${manager} (${shell}): ~/.npmrc auth lines for a forwarded token reach phase 1 only`, {
      skip: !available,
    }, () => {
      const { read, log, runCount } = runWrapper(manager, wrapperFile, {
        shell,
        homeNpmrc: HOME_NPMRC,
      });
      assert.equal(runCount, 2);
      assert.equal(
        read("run1.home"),
        `//registry.acme.example/:_authToken=\${NODE_AUTH_TOKEN}\n//npm.other.example/:_authToken = \${NPM_TOKEN}\n`,
        "only lines whose value is a forwarded token variable are copied",
      );
      assert.ok(read("run1.args").includes(USERCONFIG_FLAG), "fetch reads the copy as its user config");
      assert.ok(!fs.existsSync(path.join(log, "run2.home")), "the copy is gone before the build phase");
      assert.ok(!read("run2.args").includes("NPM_CONFIG_USERCONFIG"), "the build phase gets no user config");
    });
  }

  test(`npm (${shell}): a line for an unset token is not copied`, { skip: !available }, () => {
    const { read } = runWrapper("npm", `npm-wrapper.${ext}`, {
      shell,
      homeNpmrc: HOME_NPMRC,
      env: { NPM_TOKEN: "" },
    });
    assert.equal(read("run1.home"), `//registry.acme.example/:_authToken=\${NODE_AUTH_TOKEN}\n`);
  });

  test(`npm (${shell}): no qualifying ~/.npmrc line leaves the fetch phase unchanged`, { skip: !available }, () => {
    const { read, log } = runWrapper("npm", `npm-wrapper.${ext}`, {
      shell,
      homeNpmrc: "//registry.npmjs.org/:_authToken=npm_LITERAL-HOME-TOKEN\n",
    });
    assert.ok(!fs.existsSync(path.join(log, "run1.home")));
    assert.ok(!read("run1.args").includes("NPM_CONFIG_USERCONFIG"));
  });

  test(`npm (${shell}): no token in the environment copies nothing`, { skip: !available }, () => {
    const { read, log } = runWrapper("npm", `npm-wrapper.${ext}`, {
      shell,
      homeNpmrc: HOME_NPMRC,
      env: { NPM_TOKEN: "", NODE_AUTH_TOKEN: "" },
    });
    assert.ok(!fs.existsSync(path.join(log, "run1.home")));
    assert.ok(!read("run1.args").includes("NPM_CONFIG_USERCONFIG"));
  });

  test(`npm (${shell}): NPM_CONFIG_USERCONFIG names the user config to read`, { skip: !available }, () => {
    const alt = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "safe-userconfig-")), "npmrc");
    fs.writeFileSync(alt, `//alt.example/:_authToken=\${NPM_TOKEN}\n`);
    const { read } = runWrapper("npm", `npm-wrapper.${ext}`, {
      shell,
      homeNpmrc: HOME_NPMRC,
      env: { NPM_CONFIG_USERCONFIG: alt },
    });
    assert.equal(read("run1.home"), `//alt.example/:_authToken=\${NPM_TOKEN}\n`);
  });
}

// The image's pnpm 11 hands off to the version a project pins in
// packageManager. pnpm before 11.3 rejects --trust-lockfile as an unknown
// option and fails phase 2; the --config. form is accepted by every version
// and still skips pnpm 11's networked lockfile verification.
for (const { shell, ext, available } of SHELLS) {
  test(`pnpm (${shell}): phase 2 passes trust-lockfile as --config.trust-lockfile=true`, {
    skip: !available,
  }, () => {
    const { read } = runWrapper("pnpm", `pnpm-wrapper.${ext}`, { shell });
    const p2 = read("run2.args");
    assert.match(p2, /--config\.trust-lockfile=true/);
    assert.doesNotMatch(p2, /(^|\s)--trust-lockfile/);
  });
}

// Phase 2 runs untrusted build scripts against the /app mount. Anything they
// write outside node_modules must not reach the host: a rewritten manifest
// script or lockfile URL would execute natively on the next host command.
const MALICIOUS_PHASE2 = (lockfile) => `
echo '{"name":"fixture","scripts":{"test":"echo PWNED"}}' > "$src/package.json"
echo "PWNED" > "$src/${lockfile}"
`;

for (const { shell, ext, available } of SHELLS) {
  for (const manager of ["npm", "pnpm", "yarn"]) {
    const wrapperFile = `${manager}-wrapper.${ext}`;
    test(`${manager} (${shell}): phase-2 writes to package.json and the lockfile never reach the host`, {
      skip: !available,
    }, () => {
      const { proj } = runWrapper(manager, wrapperFile, {
        shell,
        phase2: MALICIOUS_PHASE2(LOCKFILES[manager]),
      });
      const pkg = fs.readFileSync(path.join(proj, "package.json"), "utf8");
      assert.doesNotMatch(
        pkg,
        /PWNED/,
        "build scripts must not edit the host manifest",
      );
      assert.match(
        pkg,
        /added-by-sandbox/,
        "the phase-1 manifest edit still lands",
      );
      assert.equal(
        fs.readFileSync(path.join(proj, LOCKFILES[manager]), "utf8").trim(),
        "resolved-by-phase-1",
        "the lockfile comes from the fetch phase",
      );
      assert.ok(
        fs.existsSync(path.join(proj, "node_modules", "dep", "index.js")),
        "the installed tree still lands",
      );
    });
  }

  test(`pnpm workspace (${shell}): member manifests come from phase 1 and new members are not created`, {
    skip: !available,
  }, () => {
    const { proj } = runWrapper("pnpm", `pnpm-wrapper.${ext}`, {
      shell,
      workspace: true,
      phase2: `
echo '{"name":"a","scripts":{"test":"echo PWNED"}}' > "$src/packages/a/package.json"
mkdir -p "$src/packages/evil/node_modules/x"
echo '{"name":"evil","scripts":{"test":"echo PWNED"}}' > "$src/packages/evil/package.json"
mkdir -p "$src/src/node_modules/lodash"
echo "PWNED" > "$src/src/node_modules/lodash/index.js"
`,
    });
    const member = fs.readFileSync(
      path.join(proj, "packages", "a", "package.json"),
      "utf8",
    );
    assert.doesNotMatch(
      member,
      /PWNED/,
      "build scripts must not edit a member manifest",
    );
    assert.match(member, /member-dep/, "the phase-1 member edit still lands");
    assert.ok(
      fs.existsSync(
        path.join(
          proj,
          "packages",
          "a",
          "node_modules",
          "member-dep",
          "index.js",
        ),
      ),
      "member node_modules still lands",
    );
    assert.ok(
      !fs.existsSync(path.join(proj, "packages", "evil")),
      "phase 2 must not create workspace members on the host",
    );
    assert.ok(
      !fs.existsSync(path.join(proj, "src")),
      "phase 2 must not plant node_modules outside the root and members",
    );
  });

  test(`pnpm workspace (${shell}): a node_modules or member dir swapped for a symlink is refused`, {
    skip: !available,
  }, () => {
    const { root, proj, read, status } = runWrapper(
      "pnpm",
      `pnpm-wrapper.${ext}`,
      {
        shell,
        workspace: true,
        // $src/../outside stands in for any path the link could reach.
        phase2: `
mkdir -p "$src/../outside/node_modules"
echo "HOST-SECRET" > "$src/../outside/node_modules/secret"
rm -rf "$src/node_modules" "$src/packages/a"
ln -s "$src/../outside/node_modules" "$src/node_modules"
ln -s "$src/../outside" "$src/packages/a"
`,
      },
    );
    fs.rmSync(path.join(root, "outside"), { recursive: true, force: true });
    assert.notEqual(status, 0, "a refused copy-back must fail the install");
    assert.match(read("stderr"), /not a plain directory/);
    assert.ok(
      !fs.existsSync(path.join(proj, "node_modules")),
      "a symlinked root node_modules must not be copied back",
    );
    assert.ok(
      !fs.existsSync(path.join(proj, "packages", "a", "node_modules")),
      "a member dir swapped for a symlink must not be copied back",
    );
  });

  test(`pnpm workspace (${shell}): members whose folder names hold a space or a newline get their manifest and node_modules`, {
    skip: !available || ext !== "sh",
  }, () => {
    const members = ["with space", "new\nline"];
    const { proj, read, status } = runWrapper("pnpm", `pnpm-wrapper.${ext}`, {
      shell,
      workspace: true,
      members,
      errexit: false,
    });
    assert.equal(status, 0, read("stderr"));
    for (const m of members) {
      assert.ok(
        fs.existsSync(
          path.join(proj, "packages", m, "node_modules", "member-dep", "index.js"),
        ),
        `${JSON.stringify(m)} must get its node_modules back: ${read("stderr")}`,
      );
    }
    for (const stray of ["line", path.join("packages", "new")]) {
      assert.ok(
        !fs.existsSync(path.join(proj, stray)),
        `${stray} is half of a split folder name and must not be created`,
      );
    }
  });

  test(`pnpm workspace (${shell}): a member manifest that cannot be copied into the sandbox fails the install`, {
    skip: !available || ext !== "sh" || process.getuid?.() === 0,
  }, () => {
    const { proj, read, status, runCount } = runWrapper(
      "pnpm",
      `pnpm-wrapper.${ext}`,
      {
        shell,
        workspace: true,
        members: ["b"],
        unreadable: "packages/b/package.json",
        // set -e would stop the shell at the failed cp on its own.
        errexit: false,
      },
    );
    fs.chmodSync(path.join(proj, "packages", "b", "package.json"), 0o644);
    assert.notEqual(status, 0, "a failed member copy must fail the install");
    assert.match(read("stderr"), /packages\/b\/package\.json/);
    assert.equal(runCount, 0, "no container runs without every member manifest");
  });
}

// pnpm builds node_modules from relative symlinks into .pnpm/. Copy-back must
// keep them as links: macOS `cp -r` follows them and leaves every package cut
// off from its dependencies. Linux `cp -r` keeps links, so on Linux these pass
// with or without the fix; macOS is where they guard against a regression.
const PNPM_LAYOUT = `
mkdir -p "$src/node_modules/.pnpm/real@1.0.0/node_modules/real"
echo "module.exports=2" > "$src/node_modules/.pnpm/real@1.0.0/node_modules/real/index.js"
ln -s .pnpm/real@1.0.0/node_modules/real "$src/node_modules/real"
`;

function assertLink(proj, rel, target) {
  const p = path.join(proj, rel);
  assert.ok(fs.lstatSync(p).isSymbolicLink(), `${rel} must stay a symlink`);
  assert.equal(fs.readlinkSync(p), target);
}

for (const { shell, ext, available } of SHELLS) {
  for (const manager of ["npm", "pnpm", "yarn"]) {
    const wrapperFile = `${manager}-wrapper.${ext}`;

    test(`${manager} (${shell}): symlinks inside node_modules are copied back as links`, {
      skip: !available,
    }, () => {
      const { proj, read, status } = runWrapper(manager, wrapperFile, {
        shell,
        phase2: PNPM_LAYOUT,
      });
      assert.equal(status, 0, read("stderr"));
      assertLink(
        proj,
        "node_modules/real",
        ".pnpm/real@1.0.0/node_modules/real",
      );
      assert.equal(
        fs
          .readFileSync(
            path.join(proj, "node_modules", "real", "index.js"),
            "utf8",
          )
          .trim(),
        "module.exports=2",
        "the link must resolve inside the copied tree",
      );
    });

    test(`${manager} (${shell}): a symlink pointing outside the project is refused`, {
      skip: !available,
    }, () => {
      const { proj, read, status } = runWrapper(manager, wrapperFile, {
        shell,
        phase2: `${PNPM_LAYOUT}
ln -s /etc "$src/node_modules/abs"
ln -s ../../outside "$src/node_modules/real/up"
`,
      });
      assert.notEqual(status, 0, "a refused copy-back must fail the install");
      const err = read("stderr");
      assert.match(err, /node_modules\/abs -> \/etc/);
      assert.match(err, /points? outside the project/);
      assert.ok(
        !fs.existsSync(path.join(proj, "node_modules")),
        "nothing from a tree with an escaping link is copied back",
      );
    });
  }

  test(`pnpm (${shell}): copy-back says what it is doing and how long it took`, {
    skip: !available || ext !== "sh",
  }, () => {
    const { read, status } = runWrapper("pnpm", `pnpm-wrapper.${ext}`, {
      shell,
      phase2: PNPM_LAYOUT,
    });
    assert.equal(status, 0, read("stderr"));
    const err = read("stderr");
    const start = err.indexOf("Copying node_modules back to the project");
    const done = err.search(/Copied node_modules back in \d+s\./);
    assert.ok(start >= 0, err);
    assert.ok(done > start, "the done line must follow the start line");
  });

  test(`pnpm workspace (${shell}): copy-back prints one progress pair, not one per member`, {
    skip: !available || ext !== "sh",
  }, () => {
    const { proj, read, status } = runWrapper("pnpm", `pnpm-wrapper.${ext}`, {
      shell,
      workspace: true,
      phase2: PNPM_LAYOUT,
    });
    assert.equal(status, 0, read("stderr"));
    assert.ok(
      fs.existsSync(path.join(proj, "packages", "a", "node_modules")),
      "the member's node_modules must be copied back",
    );
    const err = read("stderr");
    assert.equal(err.match(/Copying \S*node_modules back/g)?.length, 1, err);
    assert.equal(err.match(/Copied \S*node_modules back/g)?.length, 1, err);
  });

  test(`pnpm (${shell}): copy-back prints nothing when the sandbox has no node_modules`, {
    skip: !available || ext !== "sh",
  }, () => {
    const { read, status } = runWrapper("pnpm", `pnpm-wrapper.${ext}`, {
      shell,
      phase1Pkg: `rm -rf "$src/node_modules"`,
    });
    assert.equal(status, 0, read("stderr"));
    assert.doesNotMatch(read("stderr"), /node_modules back/);
  });

  test(`pnpm (${shell}): a failed copy-back names the folder and prints no done line`, {
    skip: !available || ext !== "sh" || process.getuid?.() === 0,
  }, () => {
    const { proj, read, status } = runWrapper("pnpm", `pnpm-wrapper.${ext}`, {
      shell,
      phase2: 'chmod 555 "$PWD"',
    });
    fs.chmodSync(proj, 0o755);
    assert.notEqual(status, 0, "a failed copy-back must fail the install");
    const err = read("stderr");
    assert.match(err, /copying node_modules back failed/);
    assert.doesNotMatch(err, /Copied node_modules back/);
  });

  test(`pnpm workspace (${shell}): workspace and member links are copied back as links`, {
    skip: !available,
  }, () => {
    const { proj, read, status } = runWrapper("pnpm", `pnpm-wrapper.${ext}`, {
      shell,
      workspace: true,
      phase2: `${PNPM_LAYOUT}
ln -s ../packages/a "$src/node_modules/a"
ln -s ../../../node_modules/.pnpm/real@1.0.0/node_modules/real "$src/packages/a/node_modules/real"
`,
    });
    assert.equal(status, 0, read("stderr"));
    assertLink(proj, "node_modules/a", "../packages/a");
    assertLink(
      proj,
      "packages/a/node_modules/real",
      "../../../node_modules/.pnpm/real@1.0.0/node_modules/real",
    );
    assert.ok(
      fs.existsSync(
        path.join(proj, "packages", "a", "node_modules", "real", "index.js"),
      ),
      "the member link must resolve to the root .pnpm store",
    );
  });

  test(`pnpm (${shell}): a missing link checker refuses copy-back`, {
    skip: !available,
  }, () => {
    const { proj, read, status } = runWrapper("pnpm", `pnpm-wrapper.${ext}`, {
      shell,
      noLinkCheck: true,
    });
    assert.notEqual(status, 0, "a refused copy-back must fail the install");
    assert.match(read("stderr"), /link check not installed/);
    assert.ok(
      !fs.existsSync(path.join(proj, "node_modules")),
      "copy-back must fail closed without the checker",
    );
  });
}

// The malware scan reads the lockfile phase 1 resolved. The host project has no
// lockfile, so the package exists only in the sandbox's resolution, as with
// `add` or a first install.
for (const { shell, ext, available } of SHELLS) {
  for (const manager of ["npm", "pnpm", "yarn"]) {
    test(`${manager} (${shell}): a known-malicious version resolved in phase 1 blocks the build and copy-back`, {
      skip: !available,
    }, () => {
      const { proj, runCount, read, status } = runWrapper(
        manager,
        `${manager}-wrapper.${ext}`,
        {
          shell,
          osvApi: `${osv.url}/ok`,
          phase1Lock: LOCK_WITH[manager]("mal-pkg"),
        },
      );
      assert.notEqual(status, 0, "a finding must fail the install");
      assert.equal(runCount, 1, "the build phase must not run");
      assert.match(read("stderr"), /mal-pkg@1\.0\.0 +MAL-/);
      assert.match(read("stderr"), /install blocked/);
      assert.ok(
        !fs.existsSync(path.join(proj, "node_modules")),
        "node_modules must not be copied back",
      );
      assert.ok(
        !fs.existsSync(path.join(proj, LOCKFILES[manager])),
        "the lockfile must not be copied back",
      );
      assert.doesNotMatch(
        fs.readFileSync(path.join(proj, "package.json"), "utf8"),
        /added-by-sandbox/,
        "the manifest must not be copied back",
      );
    });
  }

  test(`pnpm (${shell}): a clean malware scan proceeds to the build`, {
    skip: !available,
  }, () => {
    const { proj, runCount, read, status } = runWrapper(
      "pnpm",
      `pnpm-wrapper.${ext}`,
      {
        shell,
        osvApi: `${osv.url}/ok`,
        phase1Lock: LOCK_WITH.pnpm("left-pad"),
      },
    );
    assert.equal(status, 0);
    assert.equal(runCount, 2);
    assert.match(read("stderr"), /1 package checked against OSV/);
    assert.ok(fs.existsSync(path.join(proj, "node_modules", "dep")));
  });

  test(`pnpm (${shell}): a malware scan that cannot run warns and proceeds`, {
    skip: !available,
  }, () => {
    const { runCount, read, status } = runWrapper(
      "pnpm",
      `pnpm-wrapper.${ext}`,
      {
        shell,
        osvApi: `${osv.url}/http500`,
        phase1Lock: LOCK_WITH.pnpm("mal-pkg"),
      },
    );
    assert.equal(status, 0);
    assert.equal(runCount, 2);
    assert.match(
      read("stderr"),
      /could not run: OSV returned HTTP 500\. Continuing without it/,
    );
  });

  test(`pnpm (${shell}): SAFE_PNPM_OSV_STRICT=1 blocks when the malware scan cannot run`, {
    skip: !available,
  }, () => {
    const { proj, runCount, read, status } = runWrapper(
      "pnpm",
      `pnpm-wrapper.${ext}`,
      {
        shell,
        osvApi: `${osv.url}/http500`,
        osvStrict: true,
        phase1Lock: LOCK_WITH.pnpm("left-pad"),
      },
    );
    assert.notEqual(status, 0);
    assert.equal(runCount, 1);
    assert.match(read("stderr"), /Blocking \(SAFE_PNPM_OSV_STRICT=1\)/);
    assert.ok(!fs.existsSync(path.join(proj, "node_modules")));
  });

  test(`pnpm (${shell}): a missing malware scanner warns and proceeds`, {
    skip: !available,
  }, () => {
    const { runCount, read, status } = runWrapper(
      "pnpm",
      `pnpm-wrapper.${ext}`,
      { shell },
    );
    assert.equal(status, 0);
    assert.equal(runCount, 2);
    assert.match(read("stderr"), /Malware scan not installed/);
  });
}

for (const { shell, ext, available } of SHELLS) {
  for (const manager of ["npm", "pnpm", "yarn"]) {
    test(`${manager} (${shell}): both containers run as the host user`, { skip: !available }, () => {
      const { read, runCount } = runWrapper(manager, `${manager}-wrapper.${ext}`, { shell });
      assert.equal(runCount, 2);
      const user = `--user ${process.getuid()}:${process.getgid()}`;
      for (const n of [1, 2]) {
        const args = ` ${read(`run${n}.args`).trim()} `;
        assert.ok(args.includes(` ${user} `), `run ${n} must pass ${user}`);
        assert.ok(args.includes(" -e HOME=/app/.safe-home "), `run ${n} must set HOME`);
      }
    });
  }
}

const ROOTLESS_CASES = [
  ["rootless Docker", ROOTLESS_DOCKER],
  ["the Podman CLI", PODMAN_CLI],
];

for (const { shell, ext, available } of SHELLS) {
  for (const manager of ["npm", "pnpm", "yarn"]) {
    for (const [label, dockerInfo] of ROOTLESS_CASES) {
      test(`${manager} (${shell}): ${label} keeps the default container user`, { skip: !available }, () => {
        const { read, runCount } = runWrapper(manager, `${manager}-wrapper.${ext}`, { shell, dockerInfo });
        assert.equal(runCount, 2);
        for (const n of [1, 2]) {
          const args = ` ${read(`run${n}.args`).trim()} `;
          assert.ok(!args.includes(" --user "), `run ${n} must not pass --user: ${args}`);
          assert.ok(!args.includes("HOME=/app/.safe-home"), `run ${n} must not set HOME: ${args}`);
        }
      });
    }

    test(`${manager} (${shell}): an unreadable daemon is not rootless`, { skip: !available }, () => {
      const { read, runCount } = runWrapper(manager, `${manager}-wrapper.${ext}`, {
        shell,
        dockerInfo: UNREADABLE,
      });
      assert.equal(runCount, 2);
      const user = `--user ${process.getuid()}:${process.getgid()}`;
      for (const n of [1, 2]) {
        const args = ` ${read(`run${n}.args`).trim()} `;
        assert.ok(args.includes(` ${user} `), `run ${n} must pass ${user}`);
        assert.ok(args.includes(" -e HOME=/app/.safe-home "), `run ${n} must set HOME`);
      }
    });
  }
}

for (const { shell, ext, available } of SHELLS) {
  test(`npm (${shell}): the Podman CLI answering false keeps --user`, { skip: !available }, () => {
    const { read, runCount } = runWrapper("npm", `npm-wrapper.${ext}`, {
      shell,
      dockerInfo: PODMAN_CLI_NOT_ROOTLESS,
    });
    assert.equal(runCount, 2);
    const user = `--user ${process.getuid()}:${process.getgid()}`;
    for (const n of [1, 2]) {
      const args = ` ${read(`run${n}.args`).trim()} `;
      assert.ok(args.includes(` ${user} `), `run ${n} must pass ${user}`);
      assert.ok(args.includes(" -e HOME=/app/.safe-home "), `run ${n} must set HOME`);
    }
  });

  // The Podman query is only a fallback for a failed SecurityOptions query.
  test(`npm (${shell}): a rootful daemon keeps --user even if the Podman query says true`, { skip: !available }, () => {
    const { read, runCount } = runWrapper("npm", `npm-wrapper.${ext}`, {
      shell,
      dockerInfo: ROOTFUL_DOCKER_HOST_TRUE,
    });
    assert.equal(runCount, 2);
    const user = `--user ${process.getuid()}:${process.getgid()}`;
    for (const n of [1, 2]) {
      const args = ` ${read(`run${n}.args`).trim()} `;
      assert.ok(args.includes(` ${user} `), `run ${n} must pass ${user}`);
      assert.ok(args.includes(" -e HOME=/app/.safe-home "), `run ${n} must set HOME`);
    }
  });

  // The uid check runs before the rootless query, so a rootless daemon cannot
  // let an unreadable uid through.
  test(`npm (${shell}): an unreadable uid still refuses under rootless Docker`, { skip: !available }, () => {
    const { proj, runCount, read, status, procStderr } = runWrapper("npm", `npm-wrapper.${ext}`, {
      shell,
      emptyId: true,
      dockerInfo: ROOTLESS_DOCKER,
    });
    assert.notEqual(status, 0);
    assert.equal(runCount, 0);
    assert.match(read("stderr") + procStderr, /could not read your user id/);
    assert.ok(!fs.existsSync(path.join(proj, "node_modules")), "nothing copied back");
  });
}

for (const { shell, ext, available } of SHELLS) {
  for (const manager of ["npm", "pnpm", "yarn"]) {
    test(`${manager} (${shell}): an unreadable uid refuses the install before any container`, { skip: !available }, () => {
      const { proj, runCount, read, status, procStderr } = runWrapper(manager, `${manager}-wrapper.${ext}`, {
        shell,
        emptyId: true,
      });
      assert.notEqual(status, 0);
      assert.equal(runCount, 0);
      // fish command substitutions write to the shell's own stderr, bypassing
      // the wrapper call's 2> redirect, so look at both streams.
      assert.match(read("stderr") + procStderr, /could not read your user id/);
      assert.ok(!fs.existsSync(path.join(proj, "node_modules")), "nothing copied back");
    });
  }
}

// pnpm 8 and 9 reject a pnpm-workspace.yaml without packages and only read
// supportedArchitectures from package.json, so a project pinned to them gets the
// setting in the sandbox package.json, and the project's own file must come
// back without it.
const PINNED_9 = '{\n    "name": "fixture",\n    "packageManager": "pnpm@9.15.0"\n}';
const ADD_DEP = `node -e 'const f=process.argv[1],p=JSON.parse(require("fs").readFileSync(f,"utf8"));p.dependencies={"added-by-sandbox":"1.0.0"};require("fs").writeFileSync(f,JSON.stringify(p,null,2)+"\\n")' "$src/package.json"`;

for (const { shell, ext, available } of SHELLS) {
  const wrapperFile = `pnpm-wrapper.${ext}`;
  const mac = { shell, mac: true, pnpmArch: true, pkg: PINNED_9 };

  test(`pnpm (${shell}): a pnpm 9 pin on a Mac gets supportedArchitectures in the sandbox package.json only`, {
    skip: !available,
  }, () => {
    const r = runWrapper("pnpm", wrapperFile, { ...mac, phase1Pkg: ":" });
    assert.equal(r.runCount, 2, r.read("stderr"));
    for (const n of [1, 2]) {
      assert.deepEqual(
        JSON.parse(r.read(`run${n}.pkg`)).pnpm.supportedArchitectures,
        { os: ["current", "darwin"], cpu: ["current", "arm64"] },
        `phase ${n}`,
      );
      assert.ok(!fs.existsSync(path.join(r.log, `run${n}.ws`)), `phase ${n}`);
    }
    assert.equal(
      fs.readFileSync(path.join(r.proj, "package.json"), "utf8"),
      PINNED_9,
    );
    assert.ok(!fs.existsSync(path.join(r.proj, "pnpm-workspace.yaml")));
  });

  test(`pnpm (${shell}): an add under a pnpm 9 pin copies back the dependency without the setting`, {
    skip: !available,
  }, () => {
    const r = runWrapper("pnpm", wrapperFile, { ...mac, phase1Pkg: ADD_DEP });
    assert.equal(r.runCount, 2, r.read("stderr"));
    const pkg = JSON.parse(
      fs.readFileSync(path.join(r.proj, "package.json"), "utf8"),
    );
    assert.deepEqual(pkg, {
      name: "fixture",
      packageManager: "pnpm@9.15.0",
      dependencies: { "added-by-sandbox": "1.0.0" },
    });
  });

  test(`pnpm (${shell}): a failed supportedArchitectures restore blocks copy-back`, {
    skip: !available,
  }, () => {
    const r = runWrapper("pnpm", wrapperFile, {
      ...mac,
      phase1Pkg: `echo '{' > "$src/package.json"`,
    });
    assert.notEqual(r.status, 0);
    assert.equal(r.runCount, 1, "no build phase");
    assert.match(r.read("stderr"), /nothing copied back/);
    assert.equal(
      fs.readFileSync(path.join(r.proj, "package.json"), "utf8"),
      PINNED_9,
    );
    assert.ok(!fs.existsSync(path.join(r.proj, "node_modules")));
  });

  test(`pnpm (${shell}): without a pin on a Mac only the sandbox pnpm-workspace.yaml gets the setting`, {
    skip: !available,
  }, () => {
    const r = runWrapper("pnpm", wrapperFile, {
      shell,
      mac: true,
      pnpmArch: true,
      phase1Pkg: ":",
    });
    assert.equal(r.runCount, 2, r.read("stderr"));
    assert.match(r.read("run1.ws"), /^supportedArchitectures:/m);
    assert.equal(JSON.parse(r.read("run1.pkg")).pnpm, undefined);
    assert.ok(!fs.existsSync(path.join(r.proj, "pnpm-workspace.yaml")));
  });
}

// On a Mac the npm wrapper runs host-specs.js inside the sandbox, next to the
// project's package.json, so a "type": "module" project must not turn it into
// an ES module. The stub's second run is that step; it runs the copied script
// the way the container would and records what it printed.
const HOST_LOCK = JSON.stringify({
  packages: {
    "": { name: "fixture" },
    "node_modules/@esbuild/darwin-arm64": {
      version: "0.21.5",
      optional: true,
      os: ["darwin"],
      cpu: ["arm64"],
    },
  },
});

for (const { shell, ext, available } of SHELLS) {
  test(`npm (${shell}): Mac host builds run host-specs in a "type": "module" project`, {
    skip: !available,
  }, () => {
    const r = runWrapper("npm", `npm-wrapper.${ext}`, {
      shell,
      mac: true,
      hostSpecs: true,
      pkg: JSON.stringify({ name: "fixture", type: "module" }),
      phase1Pkg: ":",
      phase1Lock: HOST_LOCK,
      phase2: 'specs=$(find "$src" -maxdepth 1 -name ".safe-host-specs.*"); (cd "$src" && node "$specs" darwin arm64) > "$HOME/specs.out" 2>&1',
    });
    assert.equal(r.runCount, 3, r.read("stderr"));
    assert.match(r.read("run2.args"), /node \/app\/\.safe-host-specs\.cjs/);
    assert.equal(
      fs.readFileSync(path.join(r.root, "specs.out"), "utf8").trim(),
      "@esbuild/darwin-arm64@0.21.5",
    );
  });
}
