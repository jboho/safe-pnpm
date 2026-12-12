<!-- markdownlint-disable MD033 MD041 -->

<h1 align="center">safe-pnpm</h1>

<p align="center">
  <strong>Docker install isolation for pnpm, npm and yarn — lifecycle scripts never run on your host</strong>
</p>

<p align="center">
  <a href="https://github.com/jboho/safe-pnpm/actions/workflows/ci.yml"><img src="https://github.com/jboho/safe-pnpm/actions/workflows/ci.yml/badge.svg" alt="CI status" /></a>
  <a href="https://www.npmjs.com/package/@jboho/safe-pnpm"><img src="https://img.shields.io/npm/v/@jboho/safe-pnpm.svg" alt="npm version" /></a>
  <a href="https://calver.org/"><img src="https://img.shields.io/badge/calver-YYYY.M.MICRO-228bff.svg" alt="CalVer" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/node-%3E%3D16-brightgreen.svg" alt="Node >=16" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-yellow.svg" alt="License: MIT" /></a>
</p>

<p align="center">
  <sub>pnpm · npm · yarn · two-phase Docker install · OSV malware scan · optional Socket scan</sub>
</p>

---

## Overview

**safe-pnpm** wraps **pnpm, npm, and yarn** so that package lifecycle scripts (`postinstall`, `preinstall`, etc.) never run on your machine.

When you run `pnpm install`, `npm install`, or `yarn install`, the wrapper pre-scans for known CVEs and malicious packages, runs the install inside an ephemeral Docker container that only sees your manifests and lockfile (never source files, `.env`, or credentials), then copies `node_modules` back. All non-install commands pass through instantly with no overhead.

| Topic               | Links                                                              |
| ------------------- | ------------------------------------------------------------------ |
| **License**         | [MIT](LICENSE)                                                     |
| **Security model**  | [docs/security.md](docs/security.md) · [SECURITY.md](SECURITY.md)  |
| **Contributing**    | [CONTRIBUTING.md](CONTRIBUTING.md)                                 |
| **Roadmap**         | [ROADMAP.md](ROADMAP.md)                                           |
| **Socket scanning** | [docs/socket.md](docs/socket.md)                                   |
| **Private registries** | [docs/private-registry.md](docs/private-registry.md)            |
| **Performance**     | [docs/performance.md](docs/performance.md)                         |
| **Versioning**      | [CalVer](https://calver.org/) `YYYY.M.MICRO`                       |

## Status

Published to npm as `@jboho/safe-pnpm` (first public release 2026.10.2, with provenance). Known gaps, tracked in [ROADMAP.md](ROADMAP.md) under M4:

- On Windows the PowerShell wrappers still run the containers as root inside Docker (`--cap-drop ALL` and `no-new-privileges` apply). macOS and Linux run them as your user.
- Rootless Docker and Podman are detected from `docker info`, and there the containers keep their default user, which is your own user on the host. CI runs a real pnpm and npm install under rootless Podman and rootless Docker on Linux.
- Unless your uid is 1000 (the image's `node` user), it has no user name inside the image, so a build script that looks up the current user (`whoami`, `os.userInfo()`) gets an error.
- The CVE audit runs on the host after the fetch, on a throwaway copy of the resolved manifests and lockfile plus your registry config. It does not run in your project directory, and pnpm skips `.pnpmfile.cjs` for it. A `yarn-path` line in `.yarnrc` is dropped for the audit.
- PowerShell is the least-tested shell: the wrappers and copy-back are tested on Linux pwsh only, and its Yarn 3+ sandbox only against a stand-in for Docker, never with a real Yarn install.
- PowerShell removes an unquoted `--` before the wrapper function sees it, so `npm run build -- --watch` reaches npm as `npm run build --watch`. Quote it to keep it: `npm run build '--' --watch`.
- In PowerShell a refusal is a terminating error (`safe-pnpm: command refused`), so `&&` chains and scripts stop there; catch it with `try`/`catch` if a script should go on. A command the wrapper passes to the real manager sets `$LASTEXITCODE` but leaves `$?` true even when it fails, as with any PowerShell function, so check `$LASTEXITCODE` rather than `&&` after a wrapped command. The same holds for the sandboxed installs of npm, pnpm, Yarn 1 and Yarn 3+: a failed fetch, a malware block, a strict-audit block or a failed build sets `$LASTEXITCODE` to non-zero without a terminating error, so the next command in an `&&` chain still runs.
- Requires Docker; developed and tested on macOS and Linux CI. On Windows only the PATH shims run in CI (`windows-latest`); the rest is not tested there.

## Install

```sh
npm install -g @jboho/safe-pnpm
safe-pnpm setup
```

Requires: Docker Desktop 4.0+, Node.js 16+, and at least one of: pnpm 7.0+, npm 7.0+, yarn 1.x.

The package is named `safe-pnpm` for historical reasons. npm and yarn are first-class — `setup` detects which managers you have installed and lets you choose which ones to wrap.

---

## Commands

### `safe-pnpm setup`

Interactive first-time installation. Checks prerequisites, builds the `safe-pnpm:latest` Docker image, and wires shell functions for each manager you enable.

```sh
safe-pnpm setup
# Detected package managers:
#   Enable pnpm   (10.33.0)  [Y/n]
#   Enable npm    (10.2.4)   [Y/n]
#   Enable yarn   (1.22.22)  [Y/n]

source ~/.zshrc    # or open a new terminal
```

### `safe-pnpm update`

Refresh wrapper files and rebuild the Docker image after a package update. If `update` detects a manager that wasn't enabled before, it offers to add it:

```sh
command npm update -g @jboho/safe-pnpm
safe-pnpm update
```

If you turned on global PATH shims (`safe-pnpm setup --path-shims`), `command npm` reaches the npm shim and is refused too; run npm by its absolute path instead (`safe-pnpm doctor` lists it, and the refusal message prints it). After upgrading, run `safe-pnpm update` before `safe-pnpm setup --path-shims`; setup refuses to install shims next to wrapper files from another release.

Use `command npm` here. The wrappers refuse `-g` and `--global` installs, because the sandbox would install into a container that is thrown away and change nothing on your machine. Add `command` in front (`command npm install -g PKG`) to run a global install natively, without the safety checks.

### `safe-pnpm exec -- CMD`

Run a program with the safe-pnpm PATH shims first on PATH, for it and everything it starts:

```sh
safe-pnpm exec -- nx mcp
```

The wrappers are shell functions, so a program that starts `pnpm`, `npm`, `npx`, `pnpx` or `yarn` itself (an editor, an MCP server, `child_process.spawn("pnpm")`) skips them. The shims in `~/.safe-pnpm/bin` run the same checks for those programs. `exec` passes the arguments through unchanged and exits with the program's exit code.

To put the shims first on PATH in every new shell instead (opt-in), run `safe-pnpm setup --path-shims`; `safe-pnpm setup --remove-path-shims` undoes it. What the shims cover and what they don't (absolute paths, `npm_execpath`, corepack, Dock-launched apps, CI; on Windows the `.cmd`/`.ps1` shims need PowerShell 7, `--path-shims` edits only the PowerShell profile, and cmd.exe rewrites some arguments), plus MCP server recipes: [docs/security.md](./docs/security.md#path-shims-for-programs-that-start-a-package-manager).

### `safe-pnpm doctor`

Check that everything is installed and configured correctly:

```
  ✓  Docker           running
  ✓  Image            safe-pnpm:latest present
  ✓  Installation     ~/.safe-pnpm/ present
  ✓  Wrapper files    all 9 files present
  ✓  Shell config     source line found in ~/.zshrc
  ✓  pnpm             10.33.0
  ✓  npm              10.2.4
  ✓  Node.js          v22.0.0
  ✓  CA cert          not configured (no TLS proxy)
  ✓  PATH shims       pnpm, pnpx, npm, npx in ~/.safe-pnpm/bin
  ✓  Shims on PATH    not on PATH (scoped: use safe-pnpm exec -- CMD, or setup --path-shims)

  Package managers on PATH, in lookup order
  pnpm
        ~/Library/pnpm/pnpm
  ...
```

---

## How It Works

When you run an install-class command:

| Manager | Intercepted subcommands |
|---|---|
| pnpm | `install`, `add`, `update`, `ci`, `remove`, `fetch` |
| npm | `install`, `i`, `ci`, `update`, `uninstall`, `un` |
| yarn | `install`, `add`, `remove`, `upgrade` (yarn 1); `install`, `add`, `remove`, `up`, `dedupe` (yarn 3+) |

**Flags that point an install at another directory are refused.** The checks read the lockfile in the directory you run the command from, so an install sent elsewhere would go unchecked. On an intercepted command the wrappers refuse npm's `--prefix` and `-C`, pnpm's `-C`, `--dir`, `--prefix` and `--lockfile-dir` (also as `--config.dir=` and similar), and yarn's `--cwd`, in any position, in the `--flag=DIR` form and in the shortened or single-dash spellings the managers accept. `cd` into that directory and run the command there, or put `command` in front (`command pnpm -C web install`) to run it natively without the safety checks. Commands that aren't intercepted, such as `pnpm -C web run build`, are not affected. pnpm installs are also refused when the project's `.npmrc` sets `lockfile-dir` or its `pnpm-workspace.yaml` sets `lockfileDir`; remove the setting to install through the wrapper. They are refused too when `shared-workspace-lockfile` is false (in `.npmrc`, as `sharedWorkspaceLockfile` in `pnpm-workspace.yaml`, or on the command line), since each workspace member would keep its own lockfile and there is no root lockfile to scan; set it back to true to install through the wrapper.

**`--` is refused on intercepted commands.** The sandbox adds `--ignore-scripts` and its other flags after your arguments. After `--` (or `---`, which npm and pnpm read the same way) the managers would take those flags as package names, and install scripts would run in the fetch phase, which has your registry token and the network. Drop the `--`, or put `command` in front to run it natively without the safety checks. Commands that aren't intercepted, such as `npm run test -- --watch`, get the `--` unchanged.

**yarn and pnpm run a first word that is not one of their commands as a package script.** `yarn myscript add x` and `pnpm myscript add x` run the `myscript` script with `add x` as its arguments, so the wrapper passes them through unchanged, as it does `yarn run myscript add x`. When such a word comes right after a flag the wrapper does not know (`yarn --emoji false add x`, `pnpm --silent myscript add x`), it may be that flag's value instead, and a later install word makes the command ambiguous, so it is refused: scanning it would run the script in the fetch phase, which has your registry token and the network, and passing it through would skip the scan. This includes the `yarn workspaces foreach` flags `--include`, `--exclude`, `--from` and `-j`/`--jobs`. Write such a flag as `--flag=value` (`yarn --emoji=false add x`, `yarn workspaces foreach -A --exclude=web add x`), use `yarn run` or `pnpm run` for a script (`pnpm -r run myscript add x`, since `-r` takes no value), or put `command` in front to run it natively without the safety checks. The words that lead to the command they run (yarn's `workspace`, `workspaces` and `foreach`, pnpm's `recursive`, `multi`, `m` and `with`) are matched exactly, as yarn and pnpm match them, so `pnpm Recursive add x` runs a script named `Recursive`. npm does not run scripts this way and is not affected.

**Yarn 3+ (Berry) projects run in bash, zsh, fish and PowerShell.** A project counts as Yarn 2+ when its `yarn.lock` starts with a `__metadata:` block, it has a `.yarnrc.yml`, or `package.json` sets `packageManager` to `yarn@2` or later. In a member folder of a workspace, the wrapper walks up to the nearest `yarn.lock` (stopping below your home folder) and treats that folder as the project. The sandbox runs the exact Yarn version `packageManager` pins, through corepack, and ignores `yarnPath`. Install scripts and telemetry are off in the fetch and the audit, and neither loads environment files such as `.env.yarn` (Yarn fills `${VAR}` in `~/.yarnrc.yml` from them). The fetch uses `--mode=skip-build`, the CVE audit is `yarn npm audit`, and the build runs `yarn install --immutable` offline, after `npmAuthToken`, `npmAuthIdent` and any user name or password inside a URL are removed from the sandbox copies of `.yarnrc.yml` and `~/.yarnrc.yml`. The fetch cannot reach `github.com` (the sandbox's `~/.yarnrc.yml` turns its network off there), so `yarn add` of a GitHub dependency fails in the fetch; GitHub Packages (`npm.pkg.github.com`) is still reachable. Only regular `.patch` files in `.yarn/patches` go into the sandbox, and none when `.yarn` or `.yarn/patches` is a symlink. These are refused before any container starts:

- no `packageManager` pin, a pin that is not an exact version (`yarn@4` or a range), or a Yarn 2 pin (Yarn 2 cannot fetch without running build scripts)
- Plug'n'Play, Yarn's default linker: copy-back brings back `node_modules` only, so set `nodeLinker: node-modules` (or `pnpm`) in `.yarnrc.yml`
- `plugins` in `.yarnrc.yml` or `~/.yarnrc.yml`, since a plugin is code that runs inside Yarn while your registry token is present
- `networkSettings` in either file, which could undo the sandbox's own setting for `github.com`
- `lockfileFilename`, which moves the lockfile away from the `yarn.lock` the checks read
- a line in either `.yarnrc.yml` the wrapper cannot read safely: each top-level setting has to be a plain name at the start of a line (`name: value`), not quoted, in braces or indented, and the file may hold only printable ASCII and tabs (YAML reads a carriage return inside a line as a line break, which could hide a setting from the checks)
- `${VAR}` or a backslash in the project's `.yarnrc.yml` outside `npmAuthToken` and `npmAuthIdent`: Yarn fills environment variables into any setting, so a path setting could write your registry token into the project
- a registry, proxy or TLS setting in the project's `.yarnrc.yml` (`npmRegistryServer`, `npmScopes.NAME.npmRegistryServer`, `npmAuditRegistry`, `httpProxy`, `httpsProxy`, `enableStrictSsl`, `caFilePath`, `httpsCaFilePath`, `httpsCertFilePath`, `httpsKeyFilePath`) that `~/.yarnrc.yml` does not set to the same value. The fetch has your `~/.yarnrc.yml`, tokens included, and Yarn can send a top-level `npmAuthToken` to whatever registry the project names. The comparison ignores the case of the scheme and host, a user name or password in the URL, and a trailing slash. The public npm registries (`https://registry.npmjs.org`, `https://registry.yarnpkg.com`) and `enableStrictSsl: true` always pass. Each of these settings has to fit on its key's line as a plain or quoted value, and `npmScopes` has to be a plain indented mapping, without anchors, aliases, tags, merge keys, braces or multi-line text
- an `exec:` dependency in any `package.json`, or `dependenciesMeta` with `built` set to anything but `false`: with `built`, Yarn runs an `exec:` package's script during the fetch even though install scripts are off. A `package.json` that is not valid JSON is refused too, and so is every Yarn 2+ command on a host without `node`, since the check needs it
- a line in `yarn.lock` that is not in the layout Yarn (or npm, for a Yarn 1 lockfile) writes, such as a hand-edited entry or a byte outside printable ASCII
- a package in `yarn.lock` downloaded from a server that is not one of the public npm registries or an `npmRegistryServer` in `~/.yarnrc.yml` (top-level or under `npmScopes`). Yarn writes the download URL as `__archiveUrl` when a registry keeps its tarballs at a non-standard path, and sends your registry token with that download wherever the URL points (always for a scoped package, and with `npmAlwaysAuth` for others). A Yarn 1 `resolved` URL is checked the same way, since Yarn turns it into an `__archiveUrl` when it migrates the lockfile
- a dependency in `yarn.lock` from a source the sandbox does not run. Supported are the npm registry (`npm:`), workspaces, local folders and tarballs (`file:`, `portal:`, `link:`), patches of npm or workspace packages, and http(s) tarball URLs off GitHub. Git and GitHub sources are refused, because Yarn packs them by running their scripts during the fetch, while your registry token is present; so is `exec:`, which runs a script to make the package. A Yarn 1 lockfile being migrated follows the same rule for its `resolved` URLs
- `yarn rebuild` and `yarn workspaces focus`, which cannot be split into a fetch and a separate offline build
- `yarn link`, `yarn unlink`, `yarn set resolution`, `yarn version` (not `yarn version check`) and `yarn pack --install-if-needed`, which change files and run an install outside the two phases; the message says what to do instead
- `yarn upgrade-interactive`, which asks questions, and the sandbox runs Yarn without a terminal; use `yarn up` with the versions you want

Put `command` in front (`command yarn install`) to run any refused command natively without the safety checks; in PowerShell the refusal prints the command to use instead (`yarn.cmd install`).

In PowerShell the Yarn 3+ checks and the copying into the sandbox are done by `yarn-berry-check.js` in `~/.safe-pnpm/`, which runs with the host `node`; run `safe-pnpm update` if the wrapper says it is missing. PowerShell refuses three more things: a workspace folder with a backslash in its name, a `yarn.lock` or `package.json` it cannot read, and, on Windows, a `docker` or `node` on PATH that is not an `.exe`. The fetch and build containers write straight to the terminal there, so `yarn install > log.txt` and `$out = yarn install` do not capture their output, as they do for Yarn 1, npm and pnpm.

**Download-and-run commands get a malware check only.** These fetch a package and run it straight away, so they skip the Docker sandbox, the CVE audit and Socket, and the package's code runs on your machine with your permissions:

- `npx PKG`, `npm exec PKG`, `npm init PKG`, `npm create PKG`
- `pnpm dlx PKG`, `pnpx PKG`, `pnpm create PKG`
- `yarn create PKG`, and `yarn dlx PKG` on yarn 2+

In bash, zsh, fish and PowerShell (not yet tested on native Windows) the wrappers look up the version the command would fetch (`npm view`, which reads registry metadata and runs no package code), check that `name@version` against [OSV](https://osv.dev)'s malicious-package advisories, and refuse to run the command on a hit. A `create` command checks the `create-` package the manager would fetch. If OSV or the lookup fails the command warns and runs; `SAFE_PNPM_OSV_STRICT=1` blocks instead. Paths, URLs, git specs and packages in private scopes are not checked. `npx` is wrapped only when the npm wrapper is enabled, and `pnpx` only with the pnpm wrapper. OSV only knows packages already reported as malicious, so treat anything new with care and check the name yourself.

A download-and-run command that names no version is refused when it would download, even if OSV finds nothing and even if OSV is down. OSV can only vouch for a package it has seen, and a bare command name may fetch an unrelated package: `npx tsc` without TypeScript installed fetches the `tsc` package, not TypeScript. Name a version (`npx cowsay@1.5.0`), or `@latest` to take the newest on purpose (`npx cowsay@latest`). For `npx` and `npm exec`, a command already installed in the project, a parent folder's `node_modules`, or npm's global folder runs as before, since npm runs that copy instead of downloading. `pnpm dlx`, `pnpx` and `yarn dlx` always download, so they always need a version. `create` and `init` commands are not affected. With the [PATH shims](./docs/security.md#path-shims-for-programs-that-start-a-package-manager) installed, this also refuses MCP server configs that start a server with `npx -y PKG`: add a version to the package name there.

1. **Pre-install scan** — [Socket behavioral analysis](./docs/socket.md) if configured.
2. **Copy only manifests** — `package.json`, the lockfile, workspace files, `.npmrc` / `.yarnrc` / `.yarnrc.yml` and Yarn's `.yarn/patches` go into a temp directory. Source files, `.env`, and secrets never leave the host.
3. **Fetch in Docker** — ephemeral container running as your user, `--cap-drop ALL`, `--ignore-scripts` (`--mode=skip-build` on yarn 3+). Dependencies download with any registry token available but no package code running.
4. **Malware check** — every version the fetch resolved, including packages being added, is checked against [OSV](https://osv.dev)'s malicious-package advisories. A hit stops the install before any package code runs. If OSV can't be reached the install warns and continues; `export SAFE_PNPM_OSV_STRICT=1` blocks instead. Packages in scopes your `.npmrc`/`.yarnrc`/`.yarnrc.yml` maps to a private registry are not sent to OSV. The manager's CVE audit (`pnpm audit`, `npm audit`, `yarn audit`, `yarn npm audit`) runs next, on the resolved tree, so a package passed to `add` is audited too. See [the two-phase model](./docs/security.md#two-phase-install).
5. **Build in Docker** — a second container with `--network none` and the token removed runs any lifecycle/build scripts against the downloaded store — nothing to steal, nowhere to send it. See [the two-phase model](./docs/security.md#two-phase-install).
6. **Copy results back** — `node_modules` lands in your project; the lockfile and manifests come from a snapshot taken before any build script ran. The containers are discarded.

---

## Socket.dev Scanning

[Socket](https://socket.dev) adds a third layer — behavioral analysis of package lifecycle scripts (suspicious network calls, obfuscation, typosquatting) — alongside the always-on CVE audit and OSV malware check. It is **opt-in**: authenticate once with `socket login`, then enable it per-command or per-session.

```sh
pnpm install --socket              # this invocation only
npm install --socket
yarn add lodash --socket

export SAFE_PNPM_ENABLE_SOCKET=1   # every install-class command this session
```

Put `--socket` *after* the subcommand (`pnpm install --socket`, not `pnpm --socket install`) — safe-pnpm consumes the flag before the args reach the package manager.

A scan that finds bad packages prompts (interactive) or warns and continues (non-interactive); a scan that *couldn't run* — no token, offline, quota exhausted — only warns, so an expired token never silently blocks you. In CI, set `SAFE_PNPM_SOCKET_STRICT=1` to turn both findings and scan failures into hard blocks; without it a pipeline whose Socket token has expired stays green while doing no behavioral scanning at all.

What each outcome looks like on the console (the scan runs before the Docker install):

```
→ Socket behavioral scan...
# healthy    — nothing else printed; the install proceeds
# findings   — ⚠️  Socket reported policy violations for this dependency set. Continuing in non-interactive mode.
# scan failed — ⚠️  Socket scan could not run: 401 Unauthorized. Continuing without Socket results.
# under SAFE_PNPM_SOCKET_STRICT=1, either warning becomes:
#             ✗ ... Blocking (SAFE_PNPM_SOCKET_STRICT=1).
```

```sh
export SAFE_PNPM_SOCKET_STRICT=1   # CI: block on findings AND on scan failure
```

> The Socket layer shells out to a bundled Node classifier, so **`node` must be on `PATH` at install time** for it to run (the base install already requires Node.js 16+). If `node` is missing the layer is treated as a failure — warned by default, blocked under strict mode.

See [docs/socket.md](./docs/socket.md) for the full outcome table, failure semantics, and account tiers.

---

## Strict mode (CI)

By default, a scan that could not run (offline, expired token, audit error) warns and the install continues. In CI, set one variable to block instead:

```sh
export SAFE_PNPM_STRICT=1   # block on audit, Socket and OSV findings or failures
export SAFE_PNPM_MEMORY=2g  # optional: memory limit for both containers
```

`SAFE_PNPM_OSV_STRICT=1` and `SAFE_PNPM_SOCKET_STRICT=1` set the same behavior for a single layer.

---

## Native optional dependencies on macOS

Packages such as rollup and esbuild ship one native build per platform as optional dependencies. The install runs in a Linux container, so it would pick only the Linux build, and tools you run on the Mac afterwards fail with `Cannot find module @rollup/rollup-darwin-arm64`.

On a Mac or Windows host the wrapper also fetches the Mac build, and it goes through the same malware check and CVE audit as everything else:

- **pnpm** — the sandbox copy of the project gets `supportedArchitectures` for the host: in `pnpm-workspace.yaml` when the project pins no pnpm or pnpm 11 or later, and in the `pnpm` field of `package.json` when `packageManager` or `devEngines.packageManager` pins pnpm 10 or earlier, or a version or range the wrapper can't place (such as `pnpm@latest` or `>=9`). pnpm before 10.5 rejects a workspace file without `packages`, and pnpm 8 and 9 don't read the setting there. For those projects the image's pnpm 11 warns that it ignores `pnpm.supportedArchitectures` before it hands off to the pinned pnpm, which reads it. Your own files are not changed (a `pnpm add` keeps its new dependency, without the setting), and a `supportedArchitectures` you already set is kept. This needs `pnpm-arch.js` in `~/.safe-pnpm/`; run `safe-pnpm update` if the wrapper warns that it is missing.
- **yarn** — on yarn 1, `--ignore-platform`, which fetches the builds for every platform (yarn 1 cannot name one). On yarn 3+, the sandbox copy of `.yarnrc.yml` gets `supportedArchitectures` with the host's os and cpu next to `current`; a `supportedArchitectures` you already set is kept, and your own file is not changed.
- **npm** — after the fetch, the wrapper installs the lockfile's optional packages built for the host next to the Linux ones (`npm install --no-save --ignore-scripts`), by name and version from the lockfile that was just malware-scanned. `--os`/`--cpu` can't do this: they replace the container's platform, which breaks esbuild's install script in the build container. This needs `host-specs.js` in `~/.safe-pnpm/`; run `safe-pnpm update` if the wrapper warns that it is missing.

Known limit for npm: the extra install fetches `name@version` from the registry again and does not check the lockfile's integrity hash. A nested lockfile entry (inside another package's `node_modules`) is installed at the top level instead. The malware scan and CVE audit cover the same name and version that gets installed.

On Windows the extra build is `win32`. Running `command pnpm install` to get around this skips the malware scan; use the above instead.

---

## Bypass

To bypass the wrapper and run the native binary directly:

```sh
command pnpm install   # bash, zsh and fish
command npm install
command yarn install

# With setup --path-shims, `command pnpm` reaches the shim; run the real
# binary by absolute path instead (safe-pnpm doctor lists them).

# PowerShell. With setup --path-shims, pnpm.cmd is the shim; run the
# real binary by absolute path instead.
pnpm.cmd install
npm.cmd install
yarn.cmd install
```

---

## Private Registries

Private and scoped registries work out of the box. Map the scope in the
project's `.npmrc`, put the auth line in your `~/.npmrc` with the token as a
variable (`//npm.acme.example/:_authToken=${NPM_TOKEN}`), and install normally:

```sh
export NPM_TOKEN=your-read-only-token   # or NODE_AUTH_TOKEN
pnpm install
```

The wrapper copies only the `~/.npmrc` auth lines whose value is exactly
`${NODE_AUTH_TOKEN}` or `${NPM_TOKEN}` into the fetch phase; literal tokens stay
on the host.

With a token set, npm, pnpm and Yarn 1 installs first check the project's
registry settings, so a cloned project can't send your token to a server it
picked. The wrapper refuses a project registry that is not the public npm or
Yarn registry, not a registry in your `~/.npmrc`, and not an `https://` URL
under a host your `~/.npmrc` has an auth line for (the setup above passes). It
also refuses a proxy or certificate setting that differs from your `~/.npmrc`,
and any `${...}` in the project `.npmrc` unless your `~/.npmrc` has the same
line. The refusal names the line to add to `~/.npmrc` if you trust the server.
See [private-registry.md](./docs/private-registry.md#what-the-wrapper-checks-first).

The token is available only during the script-free **fetch** phase and is
withheld (along with any `.npmrc` credential lines) during the **build** phase,
so untrusted lifecycle scripts never see it. The old `SAFE_PNPM_FORWARD_TOKENS`
opt-in is obsolete. See [private-registry.md](./docs/private-registry.md).

If a package's build step genuinely needs network (e.g. `esbuild`, `sharp`), set
`SAFE_PNPM_BUILD_NETWORK=1`; the token is still withheld.

---

## Docker Not Running

When Docker is unavailable, the wrapper fails **closed** rather than silently
running the native package manager (which would execute untrusted lifecycle
scripts on the host):

- **Interactive shell** — you are prompted before any native fallback.
- **Non-interactive (CI, scripts)** — the install is refused. To allow a native
  fallback in this case, set `SAFE_PNPM_ALLOW_NATIVE_FALLBACK=1`.

---

## Shell Support

| Shell | Config modified |
|---|---|
| zsh | `~/.zshrc` |
| bash (macOS) | `~/.bash_profile` |
| bash (Linux) | `~/.bashrc` |
| fish | `~/.config/fish/functions/{pnpm,npm,yarn}.fish` (one per enabled manager), plus `npx.fish` with npm and `pnpx.fish` with pnpm |
| PowerShell | `~/Documents/PowerShell/Microsoft.PowerShell_profile.ps1` |

---

## Further Reading

- [Security model — what's protected and what isn't](./docs/security.md)
- [Private registries — token-safe private/scoped installs](./docs/private-registry.md)
- [ADR 0001 — two-phase install design and findings](.ai/docs/decisions/0001-two-phase-private-registry.md)
- [Performance — overhead numbers and when they matter](./docs/performance.md)
- [Socket.dev behavioral scanning setup](./docs/socket.md)
- [Contributing](./CONTRIBUTING.md)
