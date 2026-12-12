# yarn Docker isolation wrapper — fish shell
# Install: copy to ~/.config/fish/functions/yarn.fish
# (safe-pnpm setup handles this automatically)
#
# Intercepts install-class yarn commands and runs them in an isolated Docker
# container that only sees package manifests (no source files, no .env).
# Escape hatch: command yarn install bypasses to native yarn.
# A Yarn 3+ project runs its pinned Yarn through corepack in the sandbox
# (_safe_pkg_yarn_berry_run); _safe_pkg_yarn_berry_check refuses what it cannot run.

function yarn
    # fish autoloads _safe_pkg_prescan.fish only by that name; it defines the
    # other _safe_pkg_ helpers, so load it before calling any of them, and
    # refuse the command when it is missing.
    functions -q _safe_pkg_prescan
    or begin
        echo "✗ safe-pnpm: _safe_pkg_prescan.fish not installed — run `safe-pnpm update`." >&2
        return 1
    end
    _safe_pkg_runner_check yarn $argv
    or return 1

    # Walk the non-flag words: an install word or alias is the subcommand, and
    # a known non-install command means native. The value of a listed flag or
    # a directory flag is skipped, unless it is an install word or a flag. Any
    # other word is a package script yarn runs (native), unless it follows an
    # unlisted flag and an install word comes later: then it may be the flag's
    # value, and the command is refused. yarn's `workspace NAME` and Yarn 2+
    # `workspaces foreach` lead to the command after them and are matched
    # exactly, as yarn does; right after an unlisted flag, `workspace` may be
    # that flag's value too. --socket is the wrapper's own flag and is
    # skipped. See _safe_pkg_subcmd in _safe_pkg_shared.sh.
    set -l install_cmds install add remove upgrade upgrade-interactive
    # Yarn 2+ also installs with up, dedupe and rebuild, and as a side effect
    # with link, unlink, version, set resolution and pack --install-if-needed
    # (refused by _safe_pkg_yarn_berry_check); Yarn 1 runs a package.json
    # script by the first three names. Without the helpers, count them, so the
    # out-of-date check below refuses them.
    set -l berry 0
    if not functions -q _safe_pkg_yarn_berry_root _safe_pkg_yarn_berry; or _safe_pkg_yarn_berry_root >/dev/null
        set berry 1
        set install_cmds $install_cmds up dedupe rebuild
    end
    set -l native_cmds run test start publish pack create init list ls info why outdated audit cache check config link unlink login logout owner tag team version versions bin generate-lock-entry import licenses autoclean help exec node
    set -l value_flags (_safe_pkg_valueflags yarn)
    set -l ninstall (string replace -a - '' -- $install_cmds)
    set -l nnative (string replace -a - '' -- $native_cmds)
    set -l subcmd
    set -l seen 0
    set -l g 0
    set -l skip 0
    set -l ws 0
    set -l pend
    set -l uf 0
    set -l amb 0
    for a in $argv
        if test "$a" = --socket
            continue
        else if string match -q -- '-*=*' $a
            set skip 0
            set uf 0
        else if string match -q -- '-*' $a
            set skip 0
            if contains -- $a $value_flags
                set skip 1
            else if functions -q _safe_pkg_dir_flag
                _safe_pkg_dir_flag yarn $a >/dev/null
                test $status -ne 1; and set skip 1
            else
                set skip 1
            end
            set uf (math 1 - $skip)
        else
            set -l n (string lower -- $a | string replace -a - '')
            test -z "$n"; and continue
            set -l pf $uf
            set uf 0
            set -l inst 0
            contains -- $n $ninstall; and set inst 1
            if test $skip -eq 1
                set skip 0
                test $inst -eq 1; or continue
            end
            set seen 1
            # The word after Yarn 2+ `version` or `set`: `version check` and
            # every `set` but `set resolution` change nothing.
            if test -n "$pend"
                if test "$pend $n" = "set resolution"
                    set subcmd setresolution
                else if test "$pend" = version; and test "$n" != check
                    set subcmd version
                end
                set pend
                break
            end
            # yarn v1 spells a global install as a subcommand; only the mutating
            # ones are install-class (refused below), `yarn global list` is not.
            if test $g -eq 1
                contains -- $n add remove upgrade; and set subcmd global
                break
            else if test "$n" = global
                set g 1
                continue
            end
            if test $ws -eq 1; and test "$n" = focus
                set subcmd focus
                break
            end
            if test $ws -eq 1; and test "$a" = foreach
                set ws 0
                continue
            end
            set ws 0
            if test $berry -eq 1; and test "$a" = workspaces
                set ws 1
                continue
            end
            if test $berry -eq 1
                switch $n
                    case link unlink
                        set subcmd $n
                        break
                    case version set
                        set pend $n
                        continue
                    case pack
                        string match -q -- '--install-if-needed*' $argv; and set subcmd packinstall
                        break
                end
            end
            if contains -- $n $nnative
                break
            else if test $inst -eq 1
                set subcmd $n
                test $amb -eq 1; and set subcmd ambiguous
                break
            else if test "$a" = workspace
                # The workspace's name is skipped like a flag's value.
                test $pf -eq 1; and set amb 1
                set skip 1
            else if test $pf -eq 1
                set amb 1
            else
                break
            end
        end
    end
    test "$pend" = version; and set subcmd version
    # Bare `yarn` runs an install (yarn v1), unless help or the version is asked for.
    if test $seen -eq 0
        set subcmd install
        for a in $argv
            contains -- $a -v --version -h --help; and set subcmd
        end
    end
    if test -z "$subcmd"
        command yarn $argv
        return
    end

    # Extract the safe-pnpm-only `--socket` flag so it never reaches yarn.
    set -l socket_flag 0
    set -l pass_args
    for a in $argv
        if test "$a" = "--socket"
            set socket_flag 1
        else
            set pass_args $pass_args $a
        end
    end

    # An older _safe_pkg_prescan.fish lacks some of the checks below, and each
    # would then be an unknown command that lets the install through.
    if not functions -q _safe_pkg_prescan _safe_pkg_is_global _safe_pkg_dir_flag _safe_pkg_yarn_berry \
            _safe_pkg_yarn_berry_root _safe_pkg_yarn_berry_check _safe_pkg_yarn_berry_run _safe_pkg_npmrc_check
        echo "✗ safe-pnpm: _safe_pkg_prescan.fish is missing or out of date; run safe-pnpm update." >&2
        return 1
    end

    # npm, pnpm and yarn stop reading flags at --, and npm and pnpm at any
    # longer run of dashes too.
    set -l dashes (string match -r -- '^-{2,}$' $pass_args)[1]
    if test -n "$dashes"
        echo "✗ safe-pnpm: $dashes is not supported through the wrapper; the sandbox adds --ignore-scripts and its other flags after your arguments, and after $dashes they would not be read as flags." >&2
        echo "  To run it without the safety checks: command yarn "(string join ' ' -- (string escape -- $pass_args)) >&2
        return 1
    end

    if test "$subcmd" = ambiguous
        echo "✗ safe-pnpm: a word before the yarn command follows a flag the wrapper does not know, so yarn could read it as that flag's value or as a package script to run with the rest as its arguments, and the wrapper cannot tell which. Write the flag as --flag=value, or run a script with yarn run." >&2
        echo "  To run it without the safety checks: command yarn "(string join ' ' -- (string escape -- $pass_args)) >&2
        return 1
    end

    if _safe_pkg_is_global $pass_args
        echo "✗ safe-pnpm: global installs are not supported through the wrapper; the sandbox would install into a throwaway container and change nothing on this machine." >&2
        echo "  To install globally without the safety checks, run: command yarn "(string join ' ' -- (string escape -- $pass_args)) >&2
        return 1
    end

    set -l dir_flag (_safe_pkg_dir_flag yarn $pass_args)
    set -l dir_status $status
    if test $dir_status -gt 1
        echo "✗ safe-pnpm: the directory-flag check failed (status $dir_status); run safe-pnpm update." >&2
        return 1
    else if test $dir_status -eq 0
        echo "✗ safe-pnpm: $dir_flag is not supported through the wrapper; the scan checks this directory's lockfile, so an install in another directory would go unchecked." >&2
        echo "  cd into that directory and run the command there. To run it without the safety checks: command yarn "(string join ' ' -- (string escape -- $pass_args)) >&2
        return 1
    end

    # string collect keeps a newline in the path from splitting it.
    set -l berry_root (_safe_pkg_yarn_berry_root | string collect)
    if test $pipestatus[1] -eq 0
        set -l why (_safe_pkg_yarn_berry_check $berry_root $subcmd)
        if test $status -eq 0
            # The reason can quote yarn.lock; terminal control bytes stay out.
            set why (string join \n -- $why | LC_ALL=C tr -d '\000-\010\013-\037\177' | string collect)
            echo "✗ safe-pnpm: $why" >&2
            echo "  To run it without the safety checks: command yarn "(string join ' ' -- (string escape -- $pass_args)) >&2
            return 1
        end
    end

    _safe_pkg_prescan yarn yarn.lock $socket_flag
    or return 1

    if not docker info >/dev/null 2>&1
        if isatty stdin
            read --prompt-str "⚠️  safe-pnpm: Docker not running. Use native yarn? [y/N] " _ans
            if string match -qi 'y*' "$_ans"
                command yarn $pass_args
            else
                return 1
            end
        else if test "$SAFE_PNPM_ALLOW_NATIVE_FALLBACK" = 1
            echo "⚠️  safe-pnpm: Docker not running — SAFE_PNPM_ALLOW_NATIVE_FALLBACK=1 set, running native yarn." >&2
            command yarn $pass_args
        else
            echo "✗ safe-pnpm: Docker not running and no TTY — refusing native yarn (set SAFE_PNPM_ALLOW_NATIVE_FALLBACK=1 to override)." >&2
            return 1
        end
        return
    end

    if set -q berry_root[1]
        _safe_pkg_yarn_berry_run $berry_root $pass_args
        return
    end

    # Both containers run as the invoking user, not root (except under rootless
    # Docker or Podman, see _safe_pkg_docker_rootless). Files they create in
    # the sandbox are then owned by that user, so cleanup can delete them on
    # Linux (Docker Desktop on macOS hides root ownership), and a process that
    # escapes the container is an ordinary user. The image has no home dir for
    # an arbitrary uid, so HOME points inside the sandbox mount.
    set -l user_flags (_safe_pkg_user_flags)
    or return 1

    set -l tmpdir (mktemp -d)
    # Host-only, never mounted into a container: the post-fetch manifest
    # snapshots that copy-back reads from.
    set -l snapdir (mktemp -d)
    _safe_pkg_track $tmpdir $snapdir

    for f in package.json yarn.lock .yarnrc .npmrc
        if test -f $f
            cp $f $tmpdir/
        end
    end

    if not _safe_pkg_npmrc_check $tmpdir yarn (pwd)
        _safe_pkg_untrack $tmpdir $snapdir
        return 1
    end

    # Per-manager cache kept under /app so phase 2 resolves fully offline, and
    # the working directory pinned to the sandbox root, which overrides a
    # --cwd in .yarnrc. See _safe_pkg_run in _safe_pkg_shared.sh.
    set -l store_flag --cache-folder /app/.safe-store --cwd /app

    # Tokens are forwarded only into the fetch phase, where --ignore-scripts
    # guarantees no package code runs. They are never present during phase 2.
    set -l token_env
    if test -n "$NODE_AUTH_TOKEN"
        set token_env $token_env -e NODE_AUTH_TOKEN
    end
    if test -n "$NPM_TOKEN"
        set token_env $token_env -e NPM_TOKEN
    end
    set token_env $token_env (_safe_pkg_user_auth $tmpdir)

    # Limits for both containers: no setuid escalation and a bounded process
    # count (a fork bomb in a build script would otherwise take down the Docker
    # VM). Memory is opt-in because legitimate builds vary widely in what they need.
    set -l hardening --security-opt no-new-privileges --pids-limit 1024
    if test -n "$SAFE_PNPM_MEMORY"
        set hardening $hardening --memory $SAFE_PNPM_MEMORY
    end

    # Phase 2 needs the flag too, or --force would prune what phase 1 added.
    set -l host_flags (_safe_pkg_host_platform yarn $tmpdir)

    # Phase 1: fetch (network on, token available, scripts disabled).
    docker run --rm --cap-drop ALL $hardening $user_flags -v "$tmpdir:/app" -w /app $token_env \
        safe-pnpm:latest yarn $pass_args --ignore-scripts $store_flag $host_flags
    set -l rc $status

    # Known-malware check on the tree phase 1 resolved, before any package
    # code runs. A hit discards the sandbox: nothing is built or copied back.
    if test $rc -eq 0
        _safe_pkg_malware_scan "$tmpdir/yarn.lock"
        or set rc 1
    end

    if test $rc -eq 0
        # Snapshot manifests and lockfile before phase 2. Phase 1 ran no package
        # code, so these hold only the package manager's own edits. Phase 2
        # build scripts can rewrite anything under /app; a rewritten
        # package.json script or lockfile URL would run natively on the next
        # host command, so copy-back reads manifests from here, never from the
        # sandbox.
        for f in package.json yarn.lock
            if test -f "$tmpdir/$f"
                cp "$tmpdir/$f" "$snapdir/$f"
            end
        end

        # CVE audit on the resolved tree, after the snapshot and before any
        # build script. A block discards the sandbox like a malware hit does.
        _safe_pkg_audit yarn yarn.lock $snapdir $tmpdir
        or set rc 1
    end

    if test $rc -eq 0
        # Strip registry credentials before any build script can run.
        _safe_pkg_strip_npmrc_auth "$tmpdir/.npmrc"
        _safe_pkg_strip_npmrc_auth "$tmpdir/.yarnrc"
        rm -f $tmpdir/.safe-home/.npmrc

        set -l net_flag --network none
        if test "$SAFE_PNPM_BUILD_NETWORK" = 1
            set net_flag
        end

        # Phase 2: build (no token, no .npmrc auth, network off by default).
        docker run --rm --cap-drop ALL $hardening $user_flags $net_flag -v "$tmpdir:/app" -w /app \
            safe-pnpm:latest yarn install --offline --force $store_flag $host_flags
        set rc $status

        # A node_modules swapped for a symlink could pull in files from anywhere
        # the link points; copy back only a plain directory.
        if test -L "$tmpdir/node_modules"; or begin; test -e "$tmpdir/node_modules"; and not test -d "$tmpdir/node_modules"; end
            echo "✗ safe-pnpm: sandbox node_modules is not a plain directory; not copied back." >&2
            set rc 1
        else if test -d "$tmpdir/node_modules"
            if _safe_pkg_links_ok $tmpdir node_modules
                rm -rf node_modules
                cp -R "$tmpdir/node_modules" node_modules
            else
                set rc 1
            end
        end
        for f in package.json yarn.lock
            if test -f "$snapdir/$f"
                cp "$snapdir/$f" $f
            end
        end
    end

    _safe_pkg_untrack $tmpdir $snapdir
    return $rc
end

# On a disk that ignores case (macOS by default) fish finds the real program
# under any spelling of its name, and autoloads this file for it too, so
# every other spelling runs the wrapper.
for _safe_pkg_n in YARN YARn YArN YArn YaRN YaRn YarN Yarn yARN yARn yArN yArn yaRN yaRn yarN
    function $_safe_pkg_n --wraps yarn
        yarn $argv
    end
end
set -e _safe_pkg_n
