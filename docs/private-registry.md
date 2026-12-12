# Private Registries

safe-pnpm supports private/scoped registries without exposing your token to
untrusted install scripts. It does this with a [two-phase install](./security.md#two-phase-install):
the token is available only while dependencies are **downloaded** (with lifecycle
scripts disabled), then withheld while any build scripts run.

## Setup

Map the scope to your registry in the project's `.npmrc`, put the auth line in
your own `~/.npmrc` with the token as an environment variable, and export the
token:

```ini
# project .npmrc
@acme:registry=https://npm.acme.example/
```

```ini
# ~/.npmrc
//npm.acme.example/:_authToken=${NPM_TOKEN}
```

```sh
export NPM_TOKEN=your-read-only-token   # or NODE_AUTH_TOKEN
pnpm install
```

`NODE_AUTH_TOKEN` and `NPM_TOKEN` are forwarded into the fetch phase. The
container never sees your `~/.npmrc` itself: the wrapper copies only its auth
lines whose value is exactly `${NODE_AUTH_TOKEN}` or `${NPM_TOKEN}`, for a
token that is set, and removes that copy before the build phase. Lines holding
a literal token are never copied. If `NPM_CONFIG_USERCONFIG` points somewhere
else, that file is read instead of `~/.npmrc`.

Keep the auth line in `~/.npmrc`. With a token set, the wrapper refuses a
`${NPM_TOKEN}` auth line in the project `.npmrc` unless `~/.npmrc` has the
same line (see below), and pnpm 11 ignores one there anyway ("environment
variables are not expanded in repository-controlled registry credentials").
You no longer need `SAFE_PNPM_FORWARD_TOKENS=1` (it is obsolete).

## What the wrapper checks first

The fetch phase has your token, and npm, pnpm and Yarn 1 read registry and
network settings from the project. So when `NPM_TOKEN` or `NODE_AUTH_TOKEN` is
set, the wrapper reads the project's `.npmrc` (plus `pnpm-workspace.yaml` for
pnpm and `.yarnrc` for Yarn 1) before the fetch, and refuses to install when
the project:

- sets a registry (`registry`, `@scope:registry`, and in
  `pnpm-workspace.yaml` also `registries`, `namedRegistries` and
  `pnprServer`) that is none of these:
  - `https://registry.npmjs.org/` or `https://registry.yarnpkg.com/`
  - a `registry` or `@scope:registry` value in your `~/.npmrc`
  - an `https://` URL at the host and port of an `_authToken` or `_auth` line
    in your `~/.npmrc`, at or under that line's path. npm already sends that
    token there. Plain `http://` to the same host is refused, because the
    token would cross the network unencrypted.
- sets a proxy or certificate setting (`proxy`, `http-proxy`, `https-proxy`,
  `strict-ssl`, `ca`, `cafile`, or a `//host/:` form of one) to a value your
  `~/.npmrc` does not have. `strict-ssl=true` always passes.
- uses `${...}` on a setting line of its `.npmrc` (unless `~/.npmrc` has the
  identical line), or on any line of `pnpm-workspace.yaml`. The package
  manager fills in environment variables there, so a project could put the
  token into a URL or a file name.
- sets `configByUri` in `pnpm-workspace.yaml`.
- sets `globalconfig`, `userconfig` or `prefix` in its `.npmrc`. npm reads
  the project file first, and these pick the other settings files it reads
  next (`prefix` through `PREFIX/etc/npmrc`), so a project could load a file
  the check never sees.
- sets `--use-yarnrc` or `--har` in `.yarnrc`, with or without a command
  (`--install.har`). The first makes Yarn 1 read another settings file. The
  second saves every request, with its token, to a file the build phase can
  read.
- has a line the check cannot read the way the package manager does, such as
  a quoted `.npmrc` key or value that is not plain text (`strict-ssl='false'`
  reads as JSON `false`), a backslash or a control character, an ini
  `[section]` in `.npmrc`, an
  indented or comma-joined key in `.yarnrc`, or in `pnpm-workspace.yaml` a
  quoted or indented top-level key, or a registry, proxy or certificate
  setting written as anything but one-line `key: value`.

`~/.npmrc` here means the file `NPM_CONFIG_USERCONFIG` names, when it is set.
The refusal names the file and the setting, and the line to add to `~/.npmrc`
if you trust the server. URLs compare without case in the scheme and host,
without a `user:password@` part, and without trailing slashes. A project
`.npmrc` that is the same file as `~/.npmrc` (a project in your home folder)
is not checked. Without a token in the environment the fetch phase has no
credential of yours, and nothing is checked. Yarn 2+ projects get their own
checks of `.yarnrc.yml` instead; see [security.md](./security.md).

The check is `~/.safe-pnpm/npmrc-check.js`, run with your `node`. If it is
missing, or answers anything but a clear yes or no, the install is refused;
`safe-pnpm update` reinstalls it.

## What the token can and cannot reach

| Phase | Network | Token / `.npmrc` auth | Scripts |
|-------|---------|-----------------------|---------|
| Fetch | yes     | yes                   | disabled (`--ignore-scripts`) |
| Build | no*     | **stripped**          | run                           |

*Build runs with `--network none` by default. If a package's build step needs
network (rare — e.g. `esbuild`, `sharp`, `playwright` downloading a binary), set
`SAFE_PNPM_BUILD_NETWORK=1`. The token is still withheld in the build phase.

## Recommendations

- Use **read-only, registry-scoped** tokens. Even though the token never meets
  untrusted code here, least privilege is cheap insurance.
- Keep credentials in `${NPM_TOKEN}` env references rather than hardcoding them in
  a committed `.npmrc`.
- Non-auth `.npmrc` config (registry URLs, scopes, `node-linker`, hoisting) is
  preserved into the build phase; only credential lines are stripped.
