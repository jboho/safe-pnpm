# pnpm Docker isolation wrapper — PowerShell
# Add to your profile: . ~/.safe-pnpm/pnpm-wrapper.ps1
# (safe-pnpm setup handles this automatically)
#
# Intercepts install-class pnpm commands and runs them in an isolated Docker
# container that only sees package manifests (no source files, no .env).
# Escape hatch: pnpm.cmd install bypasses to native pnpm.
# With the PATH shims (~/.safe-pnpm/bin) on PATH, pnpm.cmd is the shim, so the
# refusal hints print the real binary's path instead.

. "$HOME\.safe-pnpm\_safe_pkg_shared.ps1"

function global:pnpm {
    if (-not (_Safe_Pkg_Runner_Check -Manager pnpm -PassArgs $args)) { $global:LASTEXITCODE = 1; throw 'safe-pnpm: command refused' }
    $installCmds = @('install','i','add','update','up','upgrade','ci','clean-install','ic','install-clean','fetch','remove','rm','un','uninstall','uni','install-test','it','unlink','dislink')
    $nativeCmds = @('run','exec','dlx','test','t','start','stop','restart','publish','pack','list','ls','ll','la','why','outdated','audit','config','c','get','set','init','create','link','ln','rebuild','rb','approve-builds','store','root','bin','patch','patch-commit','patch-remove','import','prune','dedupe','deploy','licenses','help','env','self-update','setup','doctor','server','cat-file','cat-index','find-hash')
    $valueFlags = @(_Safe_Pkg_Valueflags pnpm)
    $installN = @($installCmds | ForEach-Object { $_ -replace '-','' })
    $nativeN = @($nativeCmds | ForEach-Object { $_ -replace '-','' })
    # Walk the non-flag words: an install word or alias is the subcommand, a
    # known non-install command means native, and anything else may be the value
    # of a flag missing from $valueFlags, so try the next word (fails closed).
    # The value of a listed flag or a directory flag is skipped, unless it is an
    # install word or a flag. See _safe_pkg_subcmd in _safe_pkg_shared.sh.
    $cmd = ''
    $seen = 0
    $skip = $false
    # Without _Safe_Pkg_Dir_Flag every unlisted flag counts as taking a value,
    # and the install is refused below.
    $hasDirFlag = [bool](Get-Command _Safe_Pkg_Dir_Flag -ErrorAction SilentlyContinue)
    foreach ($a in $args) {
        if ($a -like '-*=*') { $skip = $false; continue }
        if ($a -like '-*') {
            $skip = ($valueFlags -ccontains $a) -or -not $hasDirFlag -or [bool](_Safe_Pkg_Dir_Flag -Manager pnpm -PassArgs @($a))
            continue
        }
        $n = "$a".ToLower() -replace '-',''
        if (-not $n) { continue }
        $inst = $installN -contains $n
        if ($skip) {
            $skip = $false
            if (-not $inst) { continue }
        }
        $seen = 1
        if ($nativeN -contains $n) { break }
        if ($inst) { $cmd = $n; break }
    }
    if (-not $cmd) {
        $pnpmExe = (_Safe_Pkg_Native_Exe pnpm)
        _Safe_Pkg_Run_Native $pnpmExe $args
        return
    }

    # Extract the safe-pnpm-only --socket flag so it never reaches pnpm.
    $socketFlag = $args -ccontains '--socket'
    $passArgs = @($args | Where-Object { $_ -cne '--socket' })

    # A missing function is a non-terminating error in PowerShell, so a check
    # that calls one would print it and let the install through.
    if (@(Get-Command _Safe_Pkg_Is_Global, _Safe_Pkg_Dir_Flag, _Safe_Pkg_Quote_Args, _Safe_Pkg_Lockfile_Dir_Setting, _Safe_Pkg_Unshared_Lockfile_Setting, _Safe_Pkg_New_Temp_Dir -ErrorAction SilentlyContinue).Count -ne 6) {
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
        Write-Host "  To run it without the safety checks: $(_Safe_Pkg_Bypass pnpm) $(_Safe_Pkg_Quote_Args $passArgs)" -ForegroundColor Red
        $global:LASTEXITCODE = 1
        throw 'safe-pnpm: command refused'
    }

    if (_Safe_Pkg_Is_Global $passArgs) {
        Write-Host "✗ safe-pnpm: global installs are not supported through the wrapper; the sandbox would install into a throwaway container and change nothing on this machine." -ForegroundColor Red
        Write-Host "  To install globally without the safety checks, run: $(_Safe_Pkg_Bypass pnpm) $(_Safe_Pkg_Quote_Args $passArgs)" -ForegroundColor Red
        $global:LASTEXITCODE = 1
        throw 'safe-pnpm: command refused'
    }

    $dirFlag = _Safe_Pkg_Dir_Flag -Manager pnpm -PassArgs $passArgs
    if ($dirFlag) {
        Write-Host "✗ safe-pnpm: $dirFlag is not supported through the wrapper; the scan checks this directory's lockfile, so an install in another directory would go unchecked." -ForegroundColor Red
        Write-Host "  cd into that directory and run the command there. To run it without the safety checks: $(_Safe_Pkg_Bypass pnpm) $(_Safe_Pkg_Quote_Args $passArgs)" -ForegroundColor Red
        $global:LASTEXITCODE = 1
        throw 'safe-pnpm: command refused'
    }

    if (-not (_Safe_Pkg_Prescan -Manager pnpm -Lockfile 'pnpm-lock.yaml' -Socket:$socketFlag)) { $global:LASTEXITCODE = 1; throw 'safe-pnpm: command refused' }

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
        _Safe_Pkg_Native_Fallback -Manager pnpm -PassArgs $passArgs
        return
    }

    try { $userFlags = @(_Safe_Pkg_User) } catch {
        Write-Host "✗ $($_.Exception.Message)" -ForegroundColor Red
        $global:LASTEXITCODE = 1
        throw 'safe-pnpm: command refused'
    }

    $workspaceRoot = (Get-Location).Path
    $relPath = ""
    $d = (Get-Location).Path
    $root = [IO.Path]::GetPathRoot($d)
    # Split-Path returns "" above a Unix top-level dir (never "/"), so without
    # the $d check a project outside $HOME loops forever.
    while ($d -and $d -ne $HOME -and $d -ne $root) {
        if (Test-Path (Join-Path $d "pnpm-workspace.yaml")) {
            $workspaceRoot = $d
            $relPath = (Get-Location).Path.Substring($d.Length).TrimStart([char]'\', [char]'/')
            break
        }
        $d = Split-Path $d -Parent
    }

    $tmpDir = _Safe_Pkg_New_Temp_Dir
    # Host-only, never mounted into a container: the post-fetch manifest
    # snapshots that copy-back reads from.
    $snapDir = _Safe_Pkg_New_Temp_Dir

    # tmpDir holds a copy of .npmrc (registry token); remove both dirs even if the
    # run is interrupted with Ctrl-C.
    try {

        Push-Location $workspaceRoot
        foreach ($f in @('package.json','pnpm-lock.yaml','pnpm-workspace.yaml','.npmrc')) {
            if (Test-Path $f) { Copy-Item $f $tmpDir }
        }
        $members = @()
        if (Test-Path "pnpm-workspace.yaml") {
            $members = @(Get-ChildItem -Recurse -Filter "package.json" |
                Where-Object { $_.FullName -notmatch [regex]::Escape("node_modules") -and
                               $_.DirectoryName -ne $workspaceRoot } |
                ForEach-Object {
                    $member = $_.DirectoryName.Substring($workspaceRoot.Length).TrimStart([char]'\', [char]'/')
                    $dest = Join-Path $tmpDir $member
                    New-Item -Type Directory -Force $dest | Out-Null
                    Copy-Item $_.FullName $dest
                    $member
                })
        }
        Pop-Location

        $lockfileSetting = @(_Safe_Pkg_Lockfile_Dir_Setting -Dir $tmpDir)
        if ($lockfileSetting.Count -eq 2) {
            Write-Host "✗ safe-pnpm: $(Join-Path $workspaceRoot $lockfileSetting[0]) sets $($lockfileSetting[1]), so pnpm would write the lockfile somewhere other than the one the scan checks. Remove the setting and run the command again." -ForegroundColor Red
            $global:LASTEXITCODE = 1
            throw 'safe-pnpm: command refused'
        }
        $unshared = _Safe_Pkg_Unshared_Lockfile_Setting -Dir $tmpDir -Root $workspaceRoot -PassArgs $passArgs
        if ($unshared) {
            Write-Host "✗ safe-pnpm: $unshared, so pnpm would keep a lockfile in each workspace member and there is no root lockfile to scan." -ForegroundColor Red
            Write-Host "  Set shared-workspace-lockfile=true (the default) and run the command again. To run it without the safety checks: $(_Safe_Pkg_Bypass pnpm) $(_Safe_Pkg_Quote_Args $passArgs)" -ForegroundColor Red
            $global:LASTEXITCODE = 1
            throw 'safe-pnpm: command refused'
        }

        $workdir = if ($relPath) { "/app/$($relPath -replace '\\','/')" } else { "/app" }
        # Per-manager store kept under /app so phase 2 resolves fully offline,
        # the lockfile directory pinned to the sandbox root and the shared
        # workspace lockfile pinned on, which override any project config that
        # would move or split it. See _safe_pkg_run in
        # _safe_pkg_shared.sh.
        $storeFlag = @('--config.store-dir=/app/.safe-store','--config.lockfile-dir=/app','--config.shared-workspace-lockfile=true')

        # Tokens are forwarded only into the fetch phase, where --ignore-scripts
        # guarantees no package code runs. They are never present during phase 2.
        $tokenEnv = @()
        if ($env:NODE_AUTH_TOKEN) { $tokenEnv += @('-e','NODE_AUTH_TOKEN') }
        if ($env:NPM_TOKEN)       { $tokenEnv += @('-e','NPM_TOKEN') }
        $tokenEnv += @(_Safe_Pkg_User_Auth -TmpDir $tmpDir)

        # pnpm-arch.js deletes it when it restores the snapshot, before the
        # audit copies snapDir.
        $archSaved = Join-Path $snapDir 'arch-saved.json'
        [void](_Safe_Pkg_Host_Platform -Manager pnpm -TmpDir $tmpDir -Saved $archSaved)

        # Phase 1: fetch (network on, token available, scripts disabled).
        $p1 = @('run','--rm','--cap-drop','ALL') + (_Safe_Pkg_Hardening) + $userFlags + @('-v',"$($tmpDir):/app",'-w',$workdir) +
            $tokenEnv + @('safe-pnpm:latest','pnpm') + $passArgs + @('--ignore-scripts') + $storeFlag
        & docker @p1
        $rc = $LASTEXITCODE

        # Known-malware check on the tree phase 1 resolved, before any package
        # code runs. A hit discards the sandbox: nothing is built or copied back.
        if ($rc -eq 0 -and -not (_Safe_Pkg_Malware_Scan (Join-Path $tmpDir 'pnpm-lock.yaml'))) { $rc = 1 }

        if ($rc -eq 0) {
            $manifests = @('package.json','pnpm-lock.yaml') + @($members | ForEach-Object { Join-Path $_ 'package.json' })
            _Safe_Pkg_Copy_Files -From $tmpDir -To $snapDir -RelPaths $manifests
            if (-not (_Safe_Pkg_Pnpm_Arch_Restore (Join-Path $snapDir 'package.json') $archSaved)) { $rc = 1 }
        }

        if ($rc -eq 0) {
            # CVE audit on the resolved tree, after the snapshot and before any
            # build script. A block discards the sandbox like a malware hit does.
            if (-not (_Safe_Pkg_Audit pnpm 'pnpm-lock.yaml' $snapDir $tmpDir)) { $rc = 1 }
        }

        if ($rc -eq 0) {
            # `pnpm fetch` only populates the store; there is nothing to build.
            if ($cmd -ne 'fetch') {
                # Strip registry credentials before any build script can run.
                _Safe_Pkg_Strip_NpmrcAuth (Join-Path $tmpDir '.npmrc')
                _Safe_Pkg_Strip_NpmrcAuth (Join-Path $tmpDir '.yarnrc')
                Remove-Item -LiteralPath (Join-Path $tmpDir '.safe-home/.npmrc') -Force -ErrorAction SilentlyContinue

                $netFlag = @('--network','none')
                if ($env:SAFE_PNPM_BUILD_NETWORK -eq '1') { $netFlag = @() }

                # Phase 2: build (no token, no .npmrc auth, network off by default).
                $p2 = @('run','--rm','--cap-drop','ALL') + (_Safe_Pkg_Hardening) + $userFlags + $netFlag +
                    @('-v',"$($tmpDir):/app",'-w',$workdir,'safe-pnpm:latest','pnpm','install','--offline','--config.trust-lockfile=true') + $storeFlag
                & docker @p2
                $rc = $LASTEXITCODE
            }

            # Only node_modules at the root and in pre-existing workspace members
            # come back, so phase 2 cannot plant node_modules elsewhere in the project.
            $moduleDirs = @('node_modules') + @($members | ForEach-Object { Join-Path $_ 'node_modules' })
            foreach ($rel in $moduleDirs) {
                if (-not (_Safe_Pkg_Copy_Modules -Base $tmpDir -Rel $rel -DestRoot $workspaceRoot)) { $rc = 1 }
            }
            _Safe_Pkg_Copy_Files -From $snapDir -To $workspaceRoot -RelPaths $manifests
        }

        $global:LASTEXITCODE = $rc
    } finally {
        Remove-Item -LiteralPath $tmpDir, $snapDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}

# pnpx is pnpm dlx: same OSV check, then native.
# Escape hatch: pnpx.cmd.
function global:pnpx {
    if (-not (_Safe_Pkg_Runner_Check -Manager pnpx -PassArgs $args)) { $global:LASTEXITCODE = 1; throw 'safe-pnpm: command refused' }
    $pnpxExe = (_Safe_Pkg_Native_Exe pnpx)
    _Safe_Pkg_Run_Native $pnpxExe $args
}
