// Command lines each shell's wrappers must classify the same way. The sh,
// fish and PowerShell tests all read these tables.

const SCANNED = [
  "pnpm install",
  "pnpm i",
  "pnpm up",
  "pnpm upgrade",
  "pnpm it",
  "pnpm rm x",
  "pnpm un x",
  "pnpm uninstall x",
  "pnpm --filter app add x",
  "pnpm -C web install",
  "pnpm -r install",
  "npm ci",
  "npm add lodash",
  "npm clean-install",
  "npm cit",
  "npm rm x",
  "npm --prefix web ci",
  "npm --workspace a install x",
  "yarn add x",
  "yarn",
  "yarn --cwd web add x",
  "yarn upgrade-interactive",
  // aliases and abbreviations reported in review
  "pnpm ic",
  "pnpm clean-install",
  "pnpm uni x",
  "pnpm unlink",
  "npm u",
  "npm sit",
  "npm clean-install-test",
  "npm uninst x",
  "npm updat",
  "npm installTest",
  // value-taking flags, listed and unlisted
  "pnpm --store-dir /s add x",
  "pnpm --registry http://r add y",
  "pnpm --network-concurrency 4 install",
  "pnpm --filter test add x",
  "pnpm -rC web add x",
  "npm --audit-level high i",
  "npm --lockfile-version 3 i",
  "npm --some-future-flag value i",
  "pnpm --socket install",
  "yarn global add x",
  "yarn --silent global add x",
  "yarn global remove x",
  // -- ends the flags but not the search for the command
  "npm -- install x",
  "pnpm -- install x",
  "yarn global -- add x",
  // a directory named like a command is still a flag's value
  "npm -C test install",
  "npm --prefix bin install",
  "pnpm --prefix server install",
  // pnpm's string flags never take a flag as their value
  "pnpm -C --dir server install",
  "pnpm --reporter --dir server install",
  // yarn and pnpm: a flag with no value before the command, and the words
  // that lead to the command they run
  "yarn --silent add x",
  "pnpm --silent add x",
  "pnpm recursive add x",
  "pnpm m install",
  "pnpm with 10 install",
  "pnpm with current add x",
  "yarn workspace app add x",
];

const NATIVE = [
  "pnpm",
  "pnpm run build",
  "pnpm --filter app run add",
  "pnpm exec install",
  "npm run install",
  "npm --version",
  "npm test",
  "yarn --version",
  "yarn run x",
  "yarn --silent --version",
  "yarn --json -h",
  "yarn build",
  "pnpm --some-future-flag value run add",
  "npm cache clean",
  "npm c set x y",
  "yarn global list",
  "yarn global bin",
  "yarn global",
  "npm -C docs run build",
  "pnpm --dir test run build",
  // yarn and pnpm run the first word as a package script when it is not a
  // command
  "pnpm myscript add x",
  "pnpm myscript install",
  "pnpm recursive myscript add x",
  "pnpm dist-tag add pkg@1 next",
  "yarn myscript add x",
  "yarn myscript install",
  "yarn workspace app myscript add x",
  "pnpm with 10 myscript add x",
  // the wrapper's own --socket is removed before the manager sees the rest
  "yarn --socket myscript add x",
  "pnpm --socket myscript add x",
  // command names match exactly, so these are scripts too
  "pnpm Recursive add x",
  "pnpm With 10 install",
  "yarn Workspace app add x",
  // npm keeps reading the wrapper's --socket as a flag it does not know
  "npm --prefix --socket test install",
];

// yarn and pnpm: an unknown word right after a flag the wrapper does not know
// may be that flag's value or a package script run with the rest as its
// arguments. Scanning would run the script in the fetch phase, next to the
// registry token, and running natively would skip the scan, so both refuse.
const AMBIGUOUS = [
  "pnpm --some-future-flag value add x",
  "pnpm --silent myscript add x",
  "yarn --emoji false add x",
  "yarn --some-future-flag value add x",
  "yarn --silent myscript add x",
  "yarn --emoji --socket false add x",
  "pnpm --silent with 10 install",
  "yarn --silent workspace app add x",
];

const GLOBAL = [
  ["-g", "pkg"],
  ["pkg", "-g"],
  ["-gD", "pkg"],
  ["--global", "pkg"],
  ["--location=global", "pkg"],
  ["--location", "global", "pkg"],
  ["--global=true", "pkg"],
  ["--global=1", "pkg"],
  ["--prefix", "/x", "-g", "pkg"],
  ["-gg", "pkg"],
  ["global", "add", "pkg"],
  ["global", "remove", "pkg"],
  ["global", "upgrade"],
  // Spellings npm or pnpm also read as global (probed on npm 10, pnpm 9/10).
  ["---global", "pkg"],
  ["--global=yes", "pkg"],
  ["--global=0", "pkg"],
  ["-g=0", "pkg"],
  ["--g", "pkg"],
  ["--glo", "pkg"],
  ["---location=global", "pkg"],
  ["--locat=global", "pkg"],
  ["--locat", "global", "pkg"],
];
const LOCAL = [
  ["pkg"],
  ["--save-dev", "pkg"],
  ["--location", "project", "pkg"],
  ["--", "-g"],
  ["--legacy-peer-deps", "pkg"],
  ["--global=false", "pkg"],
  ["-g=false", "pkg"],
  ["--no-global", "pkg"],
  ["--global-style", "pkg"],
  ["--location=user", "pkg"],
  ["-G", "pkg"],
  ["global", "list"],
];

// Refused end to end by the wrapper function itself, before any docker call.
const WRAPPER_CASES = [
  ["npm", ["install", "-g", "pkg"]],
  ["npm", ["install", "--global=true", "pkg"]],
  ["pnpm", ["add", "-g", "pkg"]],
  ["yarn", ["global", "add", "pkg"]],
];

module.exports = { SCANNED, NATIVE, AMBIGUOUS, GLOBAL, LOCAL, WRAPPER_CASES };
