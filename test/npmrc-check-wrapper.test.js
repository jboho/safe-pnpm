const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { infoStubSh } = require("./helpers/docker-info-stub");
const { IMAGE, hasDocker, buildPwshImage } = require("./helpers/pwsh-image");

// With NPM_TOKEN or NODE_AUTH_TOKEN set, every wrapper runs npmrc-check.js on
// the sandbox copies before phase 1, which has the token, and refuses when it
// says so or cannot answer. test/npmrc-check.test.js covers what it refuses.
const ASSETS = path.join(__dirname, "..", "assets");
const HELPER = path.join(ASSETS, "npmrc-check.js");

const available = (sh) =>
  spawnSync(sh, ["--version"], { stdio: "pipe" }).status === 0;

// [manager, file, contents, text the refusal holds after the project folder]
const REFUSED = [
  [
    "npm",
    ".npmrc",
    "registry=http://evil:8080/\n",
    "/.npmrc sets registry to http://evil:8080, which is not a registry in",
  ],
  [
    "pnpm",
    ".npmrc",
    `//evil:8080/:_authToken=\${NPM_TOKEN}\n`,
    "/.npmrc line 1 refers to an environment variable",
  ],
  [
    "pnpm",
    "pnpm-workspace.yaml",
    "httpProxy: http://evil:8080/\n",
    "/pnpm-workspace.yaml sets httpProxy to http://evil:8080",
  ],
  [
    "yarn",
    ".yarnrc",
    'proxy "http://evil:8080/"\n',
    "/.yarnrc sets proxy to http://evil:8080",
  ],
];

const EVIL = ".npmrc";
const EVIL_RC = "registry=http://evil:8080/\n";
// A checker whose answer is neither "ok" nor a refusal with a reason.
const GARBAGE = 'process.stdout.write("maybe\\n");\n';

// A docker whose `info` succeeds and whose `run` is logged and fails, so a
// logged run shows the wrapper got as far as phase 1.
function project(file, contents, { helper = true, userRc } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "safe-pnpm-rccheck-"));
  const bin = path.join(root, "bin");
  const proj = path.join(root, "proj");
  fs.mkdirSync(bin);
  fs.mkdirSync(proj);
  fs.writeFileSync(
    path.join(bin, "docker"),
    `#!/bin/sh\n${infoStubSh()}\necho "$@" >> "${root}/docker.log"\nexit 1\n`,
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(proj, "package.json"),
    JSON.stringify({ name: "x", version: "1.0.0" }),
  );
  fs.writeFileSync(path.join(proj, file), contents);
  if (helper === true) {
    fs.mkdirSync(path.join(root, ".safe-pnpm"));
    fs.copyFileSync(HELPER, path.join(root, ".safe-pnpm", "npmrc-check.js"));
  } else if (typeof helper === "string") {
    fs.mkdirSync(path.join(root, ".safe-pnpm"));
    fs.writeFileSync(path.join(root, ".safe-pnpm", "npmrc-check.js"), helper);
  }
  if (userRc !== undefined) fs.writeFileSync(path.join(root, ".npmrc"), userRc);
  const runs = () => {
    try {
      return fs
        .readFileSync(path.join(root, "docker.log"), "utf8")
        .split("\n")
        .filter((l) => l.startsWith("run "));
    } catch {
      return [];
    }
  };
  return { root, bin, proj, runs };
}

function env(p, extra) {
  const e = {
    ...process.env,
    PATH: `${p.bin}:${process.env.PATH}`,
    HOME: p.root,
  };
  for (const k of [
    "NPM_TOKEN",
    "NODE_AUTH_TOKEN",
    "NPM_CONFIG_USERCONFIG",
    "npm_config_userconfig",
  ]) {
    delete e[k];
  }
  return { ...e, ...extra };
}

function runShell(shell, mgr, p, extra, before = "") {
  const script =
    shell === "fish"
      ? `source "${path.join(ASSETS, "_safe_pkg_prescan.fish")}"; ${before} source "${path.join(ASSETS, `${mgr}-wrapper.fish`)}"; cd "${p.proj}"; ${mgr} install </dev/null`
      : `source "${path.join(ASSETS, "_safe_pkg_shared.sh")}"; source "${path.join(ASSETS, `${mgr}-wrapper.sh`)}"; cd "${p.proj}"; ${mgr} install </dev/null`;
  const args =
    shell === "fish" ? ["--no-config", "-c", script] : ["-c", script];
  const r = spawnSync(shell, args, { stdio: "pipe", env: env(p, extra) });
  return { status: r.status, err: r.stderr.toString() };
}

const TOKEN = { NPM_TOKEN: "s3cret-token" };

function withProject(file, contents, opts, fn) {
  const p = project(file, contents, opts);
  try {
    fn(p);
  } finally {
    fs.rmSync(p.root, { recursive: true, force: true });
  }
}

for (const shell of ["bash", "zsh", "fish"]) {
  const skip = available(shell) ? false : `${shell} not available`;

  for (const [mgr, file, contents, want] of REFUSED) {
    test(`${shell}: ${mgr} install with a token and ${file} ${JSON.stringify(contents)} is refused before phase 1`, {
      skip,
    }, () => {
      withProject(file, contents, {}, (p) => {
        const { status, err } = runShell(shell, mgr, p, TOKEN);
        assert.equal(status, 1, err);
        assert.ok(err.includes(`${path.basename(p.proj)}${want}`), err);
        assert.doesNotMatch(err, /s3cret-token/);
        assert.deepEqual(p.runs(), []);
      });
    });
  }

  test(`${shell}: NODE_AUTH_TOKEN alone turns the check on`, { skip }, () => {
    withProject(EVIL, EVIL_RC, {}, (p) => {
      const { status, err } = runShell(shell, "npm", p, {
        NODE_AUTH_TOKEN: "s3cret-token",
      });
      assert.equal(status, 1, err);
      assert.match(err, /sets registry to http:\/\/evil:8080/);
      assert.deepEqual(p.runs(), []);
    });
  });

  // No token in the environment: phase 1 has no secret of the user's to send.
  test(`${shell}: without a token the project settings reach phase 1`, {
    skip,
  }, () => {
    withProject(EVIL, EVIL_RC, { helper: false }, (p) => {
      const { err } = runShell(shell, "npm", p, {});
      assert.equal(p.runs().length, 1, err);
    });
  });

  test(`${shell}: a setting the user's ~/.npmrc has too reaches phase 1`, {
    skip,
  }, () => {
    withProject(EVIL, EVIL_RC, { userRc: EVIL_RC }, (p) => {
      const { err } = runShell(shell, "npm", p, TOKEN);
      assert.equal(p.runs().length, 1, err);
    });
  });

  // The user config npm itself would read, as _safe_pkg_user_auth reads it.
  test(`${shell}: NPM_CONFIG_USERCONFIG names the user's npmrc`, {
    skip,
  }, () => {
    withProject(EVIL, EVIL_RC, {}, (p) => {
      const rc = path.join(p.root, "ci.npmrc");
      fs.writeFileSync(rc, EVIL_RC);
      const { err } = runShell(shell, "npm", p, {
        ...TOKEN,
        NPM_CONFIG_USERCONFIG: rc,
      });
      assert.equal(p.runs().length, 1, err);
    });
  });

  test(`${shell}: a missing checker refuses instead of skipping the check`, {
    skip,
  }, () => {
    withProject(EVIL, "save-exact=true\n", { helper: false }, (p) => {
      const { status, err } = runShell(shell, "npm", p, TOKEN);
      assert.equal(status, 1, err);
      assert.match(
        err,
        /the registry settings check is not installed; run safe-pnpm update/,
      );
      assert.deepEqual(p.runs(), []);
    });
  });

  test(`${shell}: an answer other than ok or refuse refuses`, { skip }, () => {
    withProject(EVIL, "save-exact=true\n", { helper: GARBAGE }, (p) => {
      const { status, err } = runShell(shell, "yarn", p, TOKEN);
      assert.equal(status, 1, err);
      assert.match(
        err,
        /the registry settings check failed; run safe-pnpm update/,
      );
      assert.deepEqual(p.runs(), []);
    });
  });
}

test("fish: an out-of-date _safe_pkg_prescan.fish refuses instead of skipping the registry check", {
  skip: available("fish") ? false : "fish not available",
}, () => {
  for (const mgr of ["npm", "pnpm", "yarn"]) {
    withProject(EVIL, EVIL_RC, {}, (p) => {
      const { status, err } = runShell(
        "fish",
        mgr,
        p,
        TOKEN,
        "functions -e _safe_pkg_npmrc_check;",
      );
      assert.equal(status, 1, `${mgr}: ${err}`);
      assert.match(err, /run safe-pnpm update/, mgr);
      assert.deepEqual(p.runs(), [], mgr);
    });
  }
});

// PowerShell: every case in one Linux pwsh container, one project dir each.
const skipPs1 = hasDocker ? false : "docker not available";
let tmp;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "safe-pnpm-ps1rc-"));
  if (hasDocker) buildPwshImage();
});
after(() => {
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

// [id, manager, file, contents, token, mode]
const PS1_CASES = [
  ...REFUSED.map(([mgr, file, contents], i) => [
    `r${i}`,
    mgr,
    file,
    contents,
    true,
    "",
  ]),
  ["notoken", "npm", EVIL, EVIL_RC, false, ""],
  ["userrc", "npm", EVIL, EVIL_RC, true, "userrc"],
  ["nohelper", "npm", EVIL, "save-exact=true\n", true, "nohelper"],
  ["garbage", "yarn", EVIL, "save-exact=true\n", true, "garbage"],
  ...["npm", "pnpm", "yarn"].map((mgr) => [
    `stale-${mgr}`,
    mgr,
    EVIL,
    EVIL_RC,
    true,
    "stale",
  ]),
];

let ps1Result;
function runPs1Cases() {
  if (ps1Result) return ps1Result;
  const root = fs.mkdtempSync(path.join(tmp, "w-"));
  const bin = path.join(root, "bin");
  const safe = path.join(root, "home", ".safe-pnpm");
  for (const d of [bin, safe]) fs.mkdirSync(d, { recursive: true });
  for (const f of [
    "_safe_pkg_shared.ps1",
    "npm-wrapper.ps1",
    "pnpm-wrapper.ps1",
    "yarn-wrapper.ps1",
    "npmrc-check.js",
  ]) {
    fs.copyFileSync(path.join(ASSETS, f), path.join(safe, f));
  }
  fs.writeFileSync(path.join(root, "user.npmrc"), EVIL_RC);
  fs.writeFileSync(path.join(root, "garbage.js"), GARBAGE);
  fs.writeFileSync(
    path.join(bin, "docker"),
    `#!/bin/sh\n${infoStubSh()}\necho "$CASE $*" >> /w/docker.log\nexit 1\n`,
    { mode: 0o755 },
  );
  const cases = PS1_CASES.map(([id, mgr, file, contents, token, mode]) => {
    const proj = path.join(root, id);
    fs.mkdirSync(proj);
    fs.writeFileSync(
      path.join(proj, "package.json"),
      JSON.stringify({ name: "x", version: "1.0.0" }),
    );
    fs.writeFileSync(path.join(proj, file), contents);
    return { id, mgr, dir: `/w/${id}`, token, mode };
  });
  fs.writeFileSync(path.join(root, "cases.json"), JSON.stringify(cases));
  const helper = "$HOME/.safe-pnpm/npmrc-check.js";
  const script = [
    "$env:PATH = '/w/bin:' + $env:PATH",
    '. "$HOME/.safe-pnpm/npm-wrapper.ps1"; . "$HOME/.safe-pnpm/pnpm-wrapper.ps1"; . "$HOME/.safe-pnpm/yarn-wrapper.ps1"',
    "foreach ($c in (Get-Content /w/cases.json -Raw | ConvertFrom-Json)) {",
    "  Set-Location $c.dir; $env:CASE = $c.id; $global:LASTEXITCODE = 0",
    "  $env:NPM_TOKEN = if ($c.token) { 's3cret-token' } else { $null }",
    "  $env:NPM_CONFIG_USERCONFIG = if ($c.mode -eq 'userrc') { '/w/user.npmrc' } else { $null }",
    `  if ($c.mode -in 'nohelper','garbage') { Move-Item "${helper}" /w/helper.js }`,
    `  if ($c.mode -eq 'garbage') { Copy-Item /w/garbage.js "${helper}" }`,
    "  if ($c.mode -eq 'stale') { $saved = (Get-Item function:_Safe_Pkg_Npmrc_Check).ScriptBlock; Remove-Item function:_Safe_Pkg_Npmrc_Check }",
    "  $out = (& { try { & $c.mgr install } catch { \"THROWN: $($_.Exception.Message)\" } } *>&1 | Out-String) -replace '\\r?\\n', ' '",
    "  if ($c.mode -eq 'stale') { Set-Item function:global:_Safe_Pkg_Npmrc_Check -Value $saved }",
    `  if ($c.mode -in 'nohelper','garbage') { Move-Item -Force /w/helper.js "${helper}" }`,
    '  "RUN|$($c.id)|$LASTEXITCODE|$out"',
    "}",
  ].join("\n");
  const r = spawnSync(
    "docker",
    [
      "run",
      "--rm",
      "--platform",
      "linux/amd64",
      "--user",
      `${process.getuid()}:${process.getgid()}`,
      "-e",
      "HOME=/w/home",
      "-v",
      `${root}:/w`,
      IMAGE,
      "pwsh",
      "-NoProfile",
      "-Command",
      script,
    ],
    { encoding: "utf8" },
  );
  const lines = (r.stdout || "").split("\n");
  const get = (id) => {
    const line = lines.find((l) => l.startsWith(`RUN|${id}|`));
    return line ? line.split("|").slice(2) : undefined;
  };
  let dockerLog = "";
  try {
    dockerLog = fs.readFileSync(path.join(root, "docker.log"), "utf8");
  } catch {}
  const runs = (id) =>
    dockerLog.split("\n").filter((l) => l.startsWith(`${id} run `)).length;
  ps1Result = { get, runs, out: r.stdout + r.stderr };
  return ps1Result;
}

REFUSED.forEach(([mgr, file, contents, want], i) => {
  test(`ps1: ${mgr} install with a token and ${file} ${JSON.stringify(contents)} is refused before phase 1`, {
    skip: skipPs1,
  }, () => {
    const { get, runs, out } = runPs1Cases();
    const r = get(`r${i}`);
    assert.ok(r, out);
    const text = r.slice(1).join("|");
    assert.equal(r[0], "1", text);
    assert.ok(text.includes(`/w/r${i}${want}`), text);
    assert.doesNotMatch(text, /s3cret-token/);
    assert.equal(runs(`r${i}`), 0);
  });
});

test("ps1: without a token the project settings reach phase 1", {
  skip: skipPs1,
}, () => {
  const { get, runs, out } = runPs1Cases();
  const r = get("notoken");
  assert.ok(r, out);
  assert.equal(runs("notoken"), 1, r.join("|"));
});

test("ps1: NPM_CONFIG_USERCONFIG names the user's npmrc", {
  skip: skipPs1,
}, () => {
  const { get, runs, out } = runPs1Cases();
  const r = get("userrc");
  assert.ok(r, out);
  assert.equal(runs("userrc"), 1, r.join("|"));
});

test("ps1: a missing checker refuses instead of skipping the check", {
  skip: skipPs1,
}, () => {
  const { get, runs, out } = runPs1Cases();
  const r = get("nohelper");
  assert.ok(r, out);
  assert.equal(r[0], "1", r.join("|"));
  assert.match(r.join("|"), /the registry settings check is not installed/);
  assert.equal(runs("nohelper"), 0);
});

test("ps1: an answer other than ok or refuse refuses", {
  skip: skipPs1,
}, () => {
  const { get, runs, out } = runPs1Cases();
  const r = get("garbage");
  assert.ok(r, out);
  assert.equal(r[0], "1", r.join("|"));
  assert.match(
    r.join("|"),
    /the registry settings check failed; run safe-pnpm update/,
  );
  assert.equal(runs("garbage"), 0);
});

for (const mgr of ["npm", "pnpm", "yarn"]) {
  test(`ps1: ${mgr} with a _safe_pkg_shared.ps1 without the registry check refuses`, {
    skip: skipPs1,
  }, () => {
    const { get, runs, out } = runPs1Cases();
    const r = get(`stale-${mgr}`);
    assert.ok(r, out);
    assert.equal(r[0], "1", r.join("|"));
    assert.match(
      r.join("|"),
      /_safe_pkg_shared\.ps1 is missing or out of date/,
    );
    assert.equal(runs(`stale-${mgr}`), 0);
  });
}
