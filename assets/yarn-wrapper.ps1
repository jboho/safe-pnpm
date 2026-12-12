# yarn Docker isolation wrapper — PowerShell
# Add to your profile: . ~/.safe-pnpm/yarn-wrapper.ps1
# (safe-pnpm setup handles this automatically)
#
# Intercepts install-class yarn commands and runs them in an isolated Docker
# container that only sees package manifests (no source files, no .env).
# Escape hatch: yarn.cmd install bypasses to native yarn.
# With the PATH shims (~/.safe-pnpm/bin) on PATH, yarn.cmd is the shim, so the
# refusal hints print the real binary's path instead.
# A Yarn 2+ project goes through _Safe_Pkg_Yarn_Berry_Check and then the
# Yarn 2+ sandbox (_Safe_Pkg_Yarn_Berry_Run); Yarn 2 itself is refused.

. "$HOME\.safe-pnpm\_safe_pkg_shared.ps1"

function global:yarn {
    if (-not (_Safe_Pkg_Runner_Check -Manager yarn -PassArgs $args)) { $global:LASTEXITCODE = 1; throw 'safe-pnpm: command refused' }
    $installCmds = @('install','add','remove','upgrade','upgrade-interactive')
    # A Yarn 2+ project also installs with up, dedupe and rebuild; Yarn 1 runs
    # a package.json script by that name. When the project cannot be told
    # apart (shared file out of date, unreadable file), count them, so the
    # checks below refuse them. A missing function is a non-terminating error
    # in PowerShell, so a check that calls one would print it and go on.
    $shared = @(Get-Command _Safe_Pkg_Is_Global, _Safe_Pkg_Dir_Flag, _Safe_Pkg_Quote_Args, _Safe_Pkg_Yarn_Berry, _Safe_Pkg_Yarn_Berry_Root, _Safe_Pkg_Yarn_Berry_Check, _Safe_Pkg_Yarn_Berry_Run, _Safe_Pkg_New_Temp_Dir, _Safe_Pkg_Npmrc_Check -ErrorAction Ignore).Count -eq 9
    $berryRoot = $null
    $berryErr = ''
    if ($shared) {
        try { $berryRoot = _Safe_Pkg_Yarn_Berry_Root } catch {
            $e = $_.Exception
            if ($e.InnerException) { $e = $e.InnerException }
            $berryErr = "$($e.Message)"
            if (-not $berryErr) { $berryErr = 'unknown error' }
        }
    }
    $berry = -not $shared -or $berryErr -or $berryRoot
    if ($berry) { $installCmds += @('up','dedupe','rebuild') }
    $nativeCmds = @('run','test','start','publish','pack','create','init','list','ls','info','why','outdated','audit','cache','check','config','link','unlink','login','logout','owner','tag','team','version','versions','bin','generate-lock-entry','import','licenses','autoclean','help','exec','node')
    $valueFlags = @(_Safe_Pkg_Valueflags yarn)
    $installN = @($installCmds | ForEach-Object { $_ -replace '-','' })
    $nativeN = @($nativeCmds | ForEach-Object { $_ -replace '-','' })
    # Walk the non-flag words: an install word or alias is the subcommand, and
    # a known non-install command means native. The value of a listed flag or
    # a directory flag is skipped, unless it is an install word or a flag. Any
    # other word is a package script yarn runs (native), unless it follows an
    # unlisted flag and an install word comes later: then it may be the flag's
    # value, and the command is refused. yarn's `workspace NAME` and Yarn 2+
    # `workspaces foreach` lead to the command after them and are matched
    # exactly, as yarn does; right after an unlisted flag, `workspace` may be
    # that flag's value too. --socket is the wrapper's own flag, removed
    # below, and is skipped. See _safe_pkg_subcmd in _safe_pkg_shared.sh.
    $cmd = ''
    $seen = 0
    $g = $false
    $skip = $false
    $ws = $false
    $pend = ''
    $uf = $false
    $amb = $false
    # Without _Safe_Pkg_Dir_Flag every unlisted flag counts as taking a value,
    # and the install is refused below.
    $hasDirFlag = [bool](Get-Command _Safe_Pkg_Dir_Flag -ErrorAction SilentlyContinue)
    foreach ($a in $args) {
        if ($a -eq '--socket') { continue }
        if ($a -like '-*=*') { $skip = $false; $uf = $false; continue }
        if ($a -like '-*') {
            $skip = ($valueFlags -ccontains $a) -or -not $hasDirFlag -or [bool](_Safe_Pkg_Dir_Flag -Manager yarn -PassArgs @($a))
            $uf = -not $skip
            continue
        }
        $n = "$a".ToLower() -replace '-',''
        if (-not $n) { continue }
        $pf = $uf
        $uf = $false
        $inst = $installN -contains $n
        if ($skip) {
            $skip = $false
            if (-not $inst) { continue }
        }
        $seen = 1
        # Yarn 2+: the word after `version` or `set` decides.
        if ($pend) {
            if ($pend -eq 'version' -and $n -eq 'check') { }
            elseif ($pend -eq 'set' -and $n -eq 'resolution') { $cmd = 'setresolution' }
            elseif ($pend -eq 'set') { }
            else { $cmd = $pend }
            $pend = ''
            break
        }
        # yarn v1 spells a global install as a subcommand; only the mutating
        # ones are install-class (refused below), `yarn global list` is not.
        if ($g) { if ($n -in 'add','remove','upgrade') { $cmd = 'global' }; break }
        if ($n -eq 'global') { $g = $true; continue }
        if ($ws -and $n -eq 'focus') { $cmd = 'focus'; break }
        if ($ws -and $a -ceq 'foreach') { $ws = $false; continue }
        $ws = $false
        if ($berry -and $a -ceq 'workspaces') { $ws = $true; continue }
        if ($berry) {
            # Refused by the Yarn 2+ checks: they change what is installed.
            if ($n -in 'link','unlink') { $cmd = $n; break }
            if ($n -in 'version','set') { $pend = $n; continue }
            if ($n -eq 'pack') {
                if ($args | Where-Object { "$_".StartsWith('--install-if-needed', [StringComparison]::Ordinal) }) { $cmd = 'packinstall' }
                break
            }
        }
        if ($nativeN -contains $n) { break }
        if ($inst) {
            $cmd = $n
            if ($amb) { $cmd = 'ambiguous' }
            break
        }
        # The workspace's name is skipped like a flag's value.
        if ($a -ceq 'workspace') { if ($pf) { $amb = $true }; $skip = $true; continue }
        if (-not $pf) { break }
        $amb = $true
    }
    # A bare `yarn version` applies the deferred version changes.
    if ($pend -eq 'version') { $cmd = 'version' }
    if ($seen -eq 0) {
        $cmd = 'install'
        if ($args | Where-Object { $_ -cin '-v','--version','-h','--help' }) { $cmd = '' }
    }
    if (-not $cmd) {
        $yarnExe = (_Safe_Pkg_Native_Exe yarn)
        _Safe_Pkg_Run_Native $yarnExe $args
        return
    }

    # Extract the safe-pnpm-only --socket flag so it never reaches yarn.
    $socketFlag = $args -ccontains '--socket'
    $passArgs = @($args | Where-Object { $_ -cne '--socket' })

    if (-not $shared) {
        Write-Host "✗ safe-pnpm: _safe_pkg_shared.ps1 is missing or out of date; run safe-pnpm update." -ForegroundColor Red
        $global:LASTEXITCODE = 1
        throw 'safe-pnpm: command refused'
    }

    # npm, pnpm and yarn stop reading flags at --, and npm and pnpm at any
    # longer run of dashes too. PowerShell drops an unquoted -- from $args,
    # but not a quoted or splatted one.
    $dashes = @($passArgs | Where-Object { $_ -match '^-{2,}$' })
    if ($dashes.Count) {
        Write-Host "✗ safe-pnpm: $($dashes[0]) is not supported through the wrapper; the sandbox adds --ignore-scripts and its other flags after your arguments, and after $($dashes[0]) they would not be read as flags." -ForegroundColor Red
        Write-Host "  To run it without the safety checks: $(_Safe_Pkg_Bypass yarn) $(_Safe_Pkg_Quote_Args $passArgs)" -ForegroundColor Red
        $global:LASTEXITCODE = 1
        throw 'safe-pnpm: command refused'
    }

    if ($cmd -eq 'ambiguous') {
        Write-Host "✗ safe-pnpm: a word before the yarn command follows a flag the wrapper does not know, so yarn could read it as that flag's value or as a package script to run with the rest as its arguments, and the wrapper cannot tell which. Write the flag as --flag=value, or run a script with yarn run." -ForegroundColor Red
        Write-Host "  To run it without the safety checks: $(_Safe_Pkg_Bypass yarn) $(_Safe_Pkg_Quote_Args $passArgs)" -ForegroundColor Red
        $global:LASTEXITCODE = 1
        throw 'safe-pnpm: command refused'
    }

    if (_Safe_Pkg_Is_Global $passArgs) {
        Write-Host "✗ safe-pnpm: global installs are not supported through the wrapper; the sandbox would install into a throwaway container and change nothing on this machine." -ForegroundColor Red
        Write-Host "  To install globally without the safety checks, run: $(_Safe_Pkg_Bypass yarn) $(_Safe_Pkg_Quote_Args $passArgs)" -ForegroundColor Red
        $global:LASTEXITCODE = 1
        throw 'safe-pnpm: command refused'
    }

    $dirFlag = _Safe_Pkg_Dir_Flag -Manager yarn -PassArgs $passArgs
    if ($dirFlag) {
        Write-Host "✗ safe-pnpm: $dirFlag is not supported through the wrapper; the scan checks this directory's lockfile, so an install in another directory would go unchecked." -ForegroundColor Red
        Write-Host "  cd into that directory and run the command there. To run it without the safety checks: $(_Safe_Pkg_Bypass yarn) $(_Safe_Pkg_Quote_Args $passArgs)" -ForegroundColor Red
        $global:LASTEXITCODE = 1
        throw 'safe-pnpm: command refused'
    }

    if ($berryErr) {
        Write-Host "✗ safe-pnpm: could not read this project's Yarn files ($berryErr), so the wrapper cannot tell which Yarn it uses and does not run the command." -ForegroundColor Red
        Write-Host "  To run it without the safety checks: $(_Safe_Pkg_Bypass yarn) $(_Safe_Pkg_Quote_Args $passArgs)" -ForegroundColor Red
        $global:LASTEXITCODE = 1
        throw 'safe-pnpm: command refused'
    }

    # A Yarn 2+ project runs only with an exact Yarn pin and after the checks
    # in _Safe_Pkg_Yarn_Berry_Check. Any error here is a refusal.
    $berrySpec = ''
    if ($berryRoot) {
        $why = 'the Yarn 2+ checks gave no answer.'
        try {
            $chk = _Safe_Pkg_Yarn_Berry_Check -Root $berryRoot -Subcmd $cmd
            if ($chk.Ok -is [bool] -and $chk.Ok -and $chk.Spec) { $berrySpec = [string]$chk.Spec }
            elseif ($chk.Reason) { $why = [string]$chk.Reason }
        } catch { $why = "the Yarn 2+ checks failed: $($_.Exception.Message)" }
        if (-not $berrySpec) {
            Write-Host "✗ safe-pnpm: $why" -ForegroundColor Red
            Write-Host "  To run it without the safety checks: $(_Safe_Pkg_Bypass yarn) $(_Safe_Pkg_Quote_Args $passArgs)" -ForegroundColor Red
            $global:LASTEXITCODE = 1
            throw 'safe-pnpm: command refused'
        }
    }

    if (-not (_Safe_Pkg_Prescan -Manager yarn -Lockfile 'yarn.lock' -Socket:$socketFlag)) { $global:LASTEXITCODE = 1; throw 'safe-pnpm: command refused' }

    # A docker that is missing or fails to start leaves $LASTEXITCODE as the
    # last command set it, so it is looked up first and the code preset. The
    # catch keeps a start failure out of a caller's try (path-shim.ps1).
    $dockerUp = [bool](Get-Command docker -ErrorAction Ignore)
    if ($dockerUp) {
        $global:LASTEXITCODE = 1
        try {
            docker info 2>$null | Out-Null
            $dockerUp = $LASTEXITCODE -eq 0
        } catch {
            $dockerUp = $false
        }
    }
    if (-not $dockerUp) {
        _Safe_Pkg_Native_Fallback -Manager yarn -PassArgs $passArgs
        return
    }

    if ($berryRoot) {
        _Safe_Pkg_Yarn_Berry_Run -Root $berryRoot -Spec $berrySpec -PassArgs $passArgs
        return
    }

    try { $userFlags = @(_Safe_Pkg_User) } catch {
        Write-Host "✗ $($_.Exception.Message)" -ForegroundColor Red
        $global:LASTEXITCODE = 1
        throw 'safe-pnpm: command refused'
    }

    $tmpDir = _Safe_Pkg_New_Temp_Dir
    # Host-only, never mounted into a container: the post-fetch manifest
    # snapshots that copy-back reads from.
    $snapDir = _Safe_Pkg_New_Temp_Dir

    # tmpDir holds a copy of .npmrc (registry token); remove both dirs even if the
    # run is interrupted with Ctrl-C.
    try {

        foreach ($f in @('package.json','yarn.lock','.yarnrc','.npmrc')) {
            if (Test-Path $f) { Copy-Item $f $tmpDir }
        }
        _Safe_Pkg_Npmrc_Check -TmpDir $tmpDir -Manager yarn -Project (Get-Location).Path

        # Per-manager cache kept under /app so phase 2 resolves fully offline,
        # and the working directory pinned to the sandbox root, which overrides
        # a --cwd in .yarnrc. See _safe_pkg_run in _safe_pkg_shared.sh.
        $storeFlag = @('--cache-folder','/app/.safe-store','--cwd','/app')

        # Tokens are forwarded only into the fetch phase, where --ignore-scripts
        # guarantees no package code runs. They are never present during phase 2.
        $tokenEnv = @()
        if ($env:NODE_AUTH_TOKEN) { $tokenEnv += @('-e','NODE_AUTH_TOKEN') }
        if ($env:NPM_TOKEN)       { $tokenEnv += @('-e','NPM_TOKEN') }
        $tokenEnv += @(_Safe_Pkg_User_Auth -TmpDir $tmpDir)

        # Phase 2 needs the flag too, or --force would prune what phase 1 added.
        $hostFlags = @(_Safe_Pkg_Host_Platform -Manager yarn -TmpDir $tmpDir)

        # Phase 1: fetch (network on, token available, scripts disabled).
        $p1 = @('run','--rm','--cap-drop','ALL') + (_Safe_Pkg_Hardening) + $userFlags + @('-v',"$($tmpDir):/app",'-w','/app') +
            $tokenEnv + @('safe-pnpm:latest','yarn') + $passArgs + @('--ignore-scripts') + $storeFlag + $hostFlags
        & docker @p1
        $rc = $LASTEXITCODE

        # Known-malware check on the tree phase 1 resolved, before any package
        # code runs. A hit discards the sandbox: nothing is built or copied back.
        if ($rc -eq 0 -and -not (_Safe_Pkg_Malware_Scan (Join-Path $tmpDir 'yarn.lock'))) { $rc = 1 }

        if ($rc -eq 0) {
            $manifests = @('package.json','yarn.lock')
            _Safe_Pkg_Copy_Files -From $tmpDir -To $snapDir -RelPaths $manifests

            # CVE audit on the resolved tree, after the snapshot and before any
            # build script. A block discards the sandbox like a malware hit does.
            if (-not (_Safe_Pkg_Audit yarn 'yarn.lock' $snapDir $tmpDir)) { $rc = 1 }
        }

        if ($rc -eq 0) {
            # Strip registry credentials before any build script can run.
            _Safe_Pkg_Strip_NpmrcAuth (Join-Path $tmpDir '.npmrc')
            _Safe_Pkg_Strip_NpmrcAuth (Join-Path $tmpDir '.yarnrc')
            Remove-Item -LiteralPath (Join-Path $tmpDir '.safe-home/.npmrc') -Force -ErrorAction SilentlyContinue

            $netFlag = @('--network','none')
            if ($env:SAFE_PNPM_BUILD_NETWORK -eq '1') { $netFlag = @() }

            # Phase 2: build (no token, no .npmrc auth, network off by default).
            $p2 = @('run','--rm','--cap-drop','ALL') + (_Safe_Pkg_Hardening) + $userFlags + $netFlag +
                @('-v',"$($tmpDir):/app",'-w','/app','safe-pnpm:latest','yarn','install','--offline','--force') + $storeFlag + $hostFlags
            & docker @p2
            $rc = $LASTEXITCODE

            if (-not (_Safe_Pkg_Copy_Modules -Base $tmpDir -Rel 'node_modules' -DestRoot (Get-Location).Path)) { $rc = 1 }
            _Safe_Pkg_Copy_Files -From $snapDir -To (Get-Location).Path -RelPaths $manifests
        }

        $global:LASTEXITCODE = $rc
    } finally {
        Remove-Item -LiteralPath $tmpDir, $snapDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
