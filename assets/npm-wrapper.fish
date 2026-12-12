# npm Docker isolation wrapper — fish shell
# Install: copy to ~/.config/fish/functions/npm.fish, and again as npx.fish
# (fish autoloads the npx function below only from a file of that name)
# (safe-pnpm setup handles this automatically)
#
# Intercepts install-class npm commands and runs them in an isolated Docker
# container that only sees package manifests (no source files, no .env).
# Escape hatch: command npm install bypasses to native npm.

function npm
    # fish autoloads _safe_pkg_prescan.fish only by that name; it defines the
    # other _safe_pkg_ helpers, so load it before calling any of them, and
    # refuse the command when it is missing.
    functions -q _safe_pkg_prescan
    or begin
        echo "✗ safe-pnpm: _safe_pkg_prescan.fish not installed — run `safe-pnpm update`." >&2
        return 1
    end
    _safe_pkg_runner_check npm $argv
    or return 1

    # Walk the non-flag words: an install word or alias is the subcommand, a
    # known non-install command means native, and anything else may be the value
    # of a flag missing from value_flags, so try the next word (fails closed).
    # The value of a listed flag or a directory flag is skipped, unless it is an
    # install word or a flag. See _safe_pkg_subcmd in _safe_pkg_shared.sh.
    set -l install_cmds install i in ins inst insta instal isnt isnta isntal isntall add ci clean-install ic install-clean isntall-clean install-test it cit install-ci-test sit clean-install-test update up upgrade udpate u uninstall un unlink remove rm r
    set -l native_cmds run run-script rum urn test t tst start stop restart exec x publish pack version v view info show config c get set ls list la ll audit outdated login logout whoami init create innit pkg prefix root bin docs help ping search team token owner access dist-tag deprecate cache link ln rebuild rb dedupe find-dupes explain why fund diff doctor
    set -l value_flags (_safe_pkg_valueflags npm)
    set -l ninstall (string replace -a - '' -- $install_cmds)
    set -l nnative (string replace -a - '' -- $native_cmds)
    set -l subcmd
    set -l seen 0
    set -l skip 0
    for a in $argv
        if string match -q -- '-*=*' $a
            set skip 0
        else if string match -q -- '-*' $a
            set skip 0
            if contains -- $a $value_flags
                set skip 1
            else if functions -q _safe_pkg_dir_flag
                _safe_pkg_dir_flag npm $a >/dev/null
                test $status -ne 1; and set skip 1
            else
                set skip 1
            end
        else
            set -l n (string lower -- $a | string replace -a - '')
            test -z "$n"; and continue
            set -l inst 0
            if contains -- $n $ninstall
                set inst 1
            else if test (string length -- $n) -ge 2; and string match -q -- "$n*" $ninstall
                set inst 1
            end
            if test $skip -eq 1
                set skip 0
                test $inst -eq 1; or continue
            end
            set seen 1
            if contains -- $n $nnative
                break
            else if test $inst -eq 1
                set subcmd $n
                break
            end
        end
    end
    if test -z "$subcmd"
        command npm $argv
        return
    end

    # Extract the safe-pnpm-only `--socket` flag so it never reaches npm.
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
    if not functions -q _safe_pkg_prescan _safe_pkg_is_global _safe_pkg_dir_flag _safe_pkg_npmrc_check
        echo "✗ safe-pnpm: _safe_pkg_prescan.fish is missing or out of date; run safe-pnpm update." >&2
        return 1
    end

    # npm, pnpm and yarn stop reading flags at --, and npm and pnpm at any
    # longer run of dashes too.
    set -l dashes (string match -r -- '^-{2,}$' $pass_args)[1]
    if test -n "$dashes"
        echo "✗ safe-pnpm: $dashes is not supported through the wrapper; the sandbox adds --ignore-scripts and its other flags after your arguments, and after $dashes they would not be read as flags." >&2
        echo "  To run it without the safety checks: command npm "(string join ' ' -- (string escape -- $pass_args)) >&2
        return 1
    end

    if _safe_pkg_is_global $pass_args
        echo "✗ safe-pnpm: global installs are not supported through the wrapper; the sandbox would install into a throwaway container and change nothing on this machine." >&2
        echo "  To install globally without the safety checks, run: command npm "(string join ' ' -- (string escape -- $pass_args)) >&2
        return 1
    end

    set -l dir_flag (_safe_pkg_dir_flag npm $pass_args)
    set -l dir_status $status
    if test $dir_status -gt 1
        echo "✗ safe-pnpm: the directory-flag check failed (status $dir_status); run safe-pnpm update." >&2
        return 1
    else if test $dir_status -eq 0
        echo "✗ safe-pnpm: $dir_flag is not supported through the wrapper; the scan checks this directory's lockfile, so an install in another directory would go unchecked." >&2
        echo "  cd into that directory and run the command there. To run it without the safety checks: command npm "(string join ' ' -- (string escape -- $pass_args)) >&2
        return 1
    end

    _safe_pkg_prescan npm package-lock.json $socket_flag
    or return 1

    if not docker info >/dev/null 2>&1
        if isatty stdin
            read --prompt-str "⚠️  safe-pnpm: Docker not running. Use native npm? [y/N] " _ans
            if string match -qi 'y*' "$_ans"
                command npm $pass_args
            else
                return 1
            end
        else if test "$SAFE_PNPM_ALLOW_NATIVE_FALLBACK" = 1
            echo "⚠️  safe-pnpm: Docker not running — SAFE_PNPM_ALLOW_NATIVE_FALLBACK=1 set, running native npm." >&2
            command npm $pass_args
        else
            echo "✗ safe-pnpm: Docker not running and no TTY — refusing native npm (set SAFE_PNPM_ALLOW_NATIVE_FALLBACK=1 to override)." >&2
            return 1
        end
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

    for f in package.json package-lock.json .npmrc
        if test -f $f
            cp $f $tmpdir/
        end
    end

    if not _safe_pkg_npmrc_check $tmpdir npm (pwd)
        _safe_pkg_untrack $tmpdir $snapdir
        return 1
    end

    # Per-manager cache kept under /app so phase 2 resolves fully offline.
    set -l store_flag --cache /app/.safe-store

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

    # Phase 1: fetch (network on, token available, scripts disabled).
    docker run --rm --cap-drop ALL $hardening $user_flags -v "$tmpdir:/app" -w /app $token_env \
        safe-pnpm:latest npm $pass_args --ignore-scripts $store_flag
    set -l rc $status

    # Known-malware check on the tree phase 1 resolved, before any package
    # code runs. A hit discards the sandbox: nothing is built or copied back.
    if test $rc -eq 0
        _safe_pkg_malware_scan "$tmpdir/package-lock.json"
        or set rc 1
    end

    if test $rc -eq 0
        # Snapshot manifests and lockfile before phase 2. Phase 1 ran no package
        # code, so these hold only the package manager's own edits. Phase 2
        # build scripts can rewrite anything under /app; a rewritten
        # package.json script or lockfile URL would run natively on the next
        # host command, so copy-back reads manifests from here, never from the
        # sandbox.
        for f in package.json package-lock.json
            if test -f "$tmpdir/$f"
                cp "$tmpdir/$f" "$snapdir/$f"
            end
        end

        # CVE audit on the resolved tree, after the snapshot and before any
        # build script. A block discards the sandbox like a malware hit does.
        _safe_pkg_audit npm package-lock.json $snapdir $tmpdir
        or set rc 1
    end

    # npm cannot fetch several platforms at once, so add the host's optional
    # packages next to the Linux ones, by name and version from the (already
    # scanned) lockfile. See _safe_pkg_npm_host_builds in _safe_pkg_shared.sh.
    # Needs the token, so it runs before the credentials are stripped.
    if test $rc -eq 0; and not contains -- "$pass_args[1]" uninstall un
        set -l host (_safe_pkg_host_os_cpu)
        if test (count $host) -eq 2
            # .cjs so a "type": "module" package.json in the sandbox doesn't
            # make node load it as an ES module (see _safe_pkg_npm_host_builds).
            if cp "$HOME/.safe-pnpm/host-specs.js" "$tmpdir/.safe-host-specs.cjs" 2>/dev/null
                docker run --rm --cap-drop ALL $hardening $user_flags -v "$tmpdir:/app" -w /app $token_env \
                    safe-pnpm:latest sh -c \
                    'specs=$(node /app/.safe-host-specs.cjs $1 $2) || exit 1; [ -z "$specs" ] || npm install --no-save --ignore-scripts --force --cache /app/.safe-store -- $specs' \
                    sh $host[1] $host[2]
                or set rc 1
                rm -f "$tmpdir/.safe-host-specs.cjs"
            else
                echo "⚠️  safe-pnpm: host-specs.js missing, so native packages for $host[1] are not installed (run: safe-pnpm update)." >&2
            end
        end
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
            safe-pnpm:latest npm rebuild $store_flag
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
        for f in package.json package-lock.json
            if test -f "$snapdir/$f"
                cp "$snapdir/$f" $f
            end
        end
    end

    _safe_pkg_untrack $tmpdir $snapdir
    return $rc
end

# npx fetches a package and runs it. Same OSV check as `npm exec`, then native.
# setup also installs this file as npx.fish, so fish autoloads it for npx.
function npx
    functions -q _safe_pkg_prescan
    or begin
        echo "✗ safe-pnpm: _safe_pkg_prescan.fish not installed — run `safe-pnpm update`." >&2
        return 1
    end
    _safe_pkg_runner_check npx $argv
    or return 1
    command npx $argv
end

# On a disk that ignores case (macOS by default) fish finds the real program
# under any spelling of its name, and autoloads this file for it too, so
# every other spelling runs the wrapper.
for _safe_pkg_n in NPM NPm NpM Npm nPM nPm npM
    function $_safe_pkg_n --wraps npm
        npm $argv
    end
end
for _safe_pkg_n in NPX NPx NpX Npx nPX nPx npX
    function $_safe_pkg_n --wraps npx
        npx $argv
    end
end
set -e _safe_pkg_n
