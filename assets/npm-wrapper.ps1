# npm Docker isolation wrapper — PowerShell
# Add to your profile: . ~/.safe-pnpm/npm-wrapper.ps1
# (safe-pnpm setup handles this automatically)
#
# Intercepts install-class npm commands and runs them in an isolated Docker
# container that only sees package manifests (no source files, no .env).
# Escape hatch: npm.cmd install bypasses to native npm.
# With the PATH shims (~/.safe-pnpm/bin) on PATH, npm.cmd is the shim, so the
# refusal hints print the real binary's path instead.

. "$HOME\.safe-pnpm\_safe_pkg_shared.ps1"

function global:npm {
    if (-not (_Safe_Pkg_Runner_Check -Manager npm -PassArgs $args)) { $global:LASTEXITCODE = 1; throw 'safe-pnpm: command refused' }
    $installCmds = @('install','i','in','ins','inst','insta','instal','isnt','isnta','isntal','isntall','add','ci','clean-install','ic','install-clean','isntall-clean','install-test','it','cit','install-ci-test','sit','clean-install-test','update','up','upgrade','udpate','u','uninstall','un','unlink','remove','rm','r')
    $nativeCmds = @('run','run-script','rum','urn','test','t','tst','start','stop','restart','exec','x','publish','pack','version','v','view','info','show','config','c','get','set','ls','list','la','ll','audit','outdated','login','logout','whoami','init','create','innit','pkg','prefix','root','bin','docs','help','ping','search','team','token','owner','access','dist-tag','deprecate','cache','link','ln','rebuild','rb','dedupe','find-dupes','explain','why','fund','diff','doctor')
    $valueFlags = @(_Safe_Pkg_Valueflags npm)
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
            $skip = ($valueFlags -ccontains $a) -or -not $hasDirFlag -or [bool](_Safe_Pkg_Dir_Flag -Manager npm -PassArgs @($a))
            continue
        }
        $n = "$a".ToLower() -replace '-',''
        if (-not $n) { continue }
        $inst = ($installN -contains $n) -or ($n.Length -ge 2 -and [bool]($installN | Where-Object { $_.StartsWith($n) }))
        if ($skip) {
            $skip = $false
            if (-not $inst) { continue }
        }
        $seen = 1
        if ($nativeN -contains $n) { break }
        if ($inst) { $cmd = $n; break }
    }
    if (-not $cmd) {
        $npmExe = (_Safe_Pkg_Native_Exe npm)
        _Safe_Pkg_Run_Native $npmExe $args
        return
    }

    # Extract the safe-pnpm-only --socket flag so it never reaches npm.
    $socketFlag = $args -ccontains '--socket'
    $passArgs = @($args | Where-Object { $_ -cne '--socket' })

    # A missing function is a non-terminating error in PowerShell, so a check
    # that calls one would print it and let the install through.
    if (@(Get-Command _Safe_Pkg_Is_Global, _Safe_Pkg_Dir_Flag, _Safe_Pkg_Quote_Args, _Safe_Pkg_New_Temp_Dir, _Safe_Pkg_Npmrc_Check -ErrorAction SilentlyContinue).Count -ne 5) {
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
        Write-Host "  To run it without the safety checks: $(_Safe_Pkg_Bypass npm) $(_Safe_Pkg_Quote_Args $passArgs)" -ForegroundColor Red
        $global:LASTEXITCODE = 1
        throw 'safe-pnpm: command refused'
    }

    if (_Safe_Pkg_Is_Global $passArgs) {
        Write-Host "✗ safe-pnpm: global installs are not supported through the wrapper; the sandbox would install into a throwaway container and change nothing on this machine." -ForegroundColor Red
        Write-Host "  To install globally without the safety checks, run: $(_Safe_Pkg_Bypass npm) $(_Safe_Pkg_Quote_Args $passArgs)" -ForegroundColor Red
        $global:LASTEXITCODE = 1
        throw 'safe-pnpm: command refused'
    }

    $dirFlag = _Safe_Pkg_Dir_Flag -Manager npm -PassArgs $passArgs
    if ($dirFlag) {
        Write-Host "✗ safe-pnpm: $dirFlag is not supported through the wrapper; the scan checks this directory's lockfile, so an install in another directory would go unchecked." -ForegroundColor Red
        Write-Host "  cd into that directory and run the command there. To run it without the safety checks: $(_Safe_Pkg_Bypass npm) $(_Safe_Pkg_Quote_Args $passArgs)" -ForegroundColor Red
        $global:LASTEXITCODE = 1
        throw 'safe-pnpm: command refused'
    }

    if (-not (_Safe_Pkg_Prescan -Manager npm -Lockfile 'package-lock.json' -Socket:$socketFlag)) { $global:LASTEXITCODE = 1; throw 'safe-pnpm: command refused' }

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
        _Safe_Pkg_Native_Fallback -Manager npm -PassArgs $passArgs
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

        foreach ($f in @('package.json','package-lock.json','.npmrc')) {
            if (Test-Path $f) { Copy-Item $f $tmpDir }
        }
        _Safe_Pkg_Npmrc_Check -TmpDir $tmpDir -Manager npm -Project (Get-Location).Path

        # Per-manager cache kept under /app so phase 2 resolves fully offline.
        $storeFlag = @('--cache','/app/.safe-store')

        # Tokens are forwarded only into the fetch phase, where --ignore-scripts
        # guarantees no package code runs. They are never present during phase 2.
        $tokenEnv = @()
        if ($env:NODE_AUTH_TOKEN) { $tokenEnv += @('-e','NODE_AUTH_TOKEN') }
        if ($env:NPM_TOKEN)       { $tokenEnv += @('-e','NPM_TOKEN') }
        $tokenEnv += @(_Safe_Pkg_User_Auth -TmpDir $tmpDir)

        # Phase 1: fetch (network on, token available, scripts disabled).
        $p1 = @('run','--rm','--cap-drop','ALL') + (_Safe_Pkg_Hardening) + $userFlags + @('-v',"$($tmpDir):/app",'-w','/app') +
            $tokenEnv + @('safe-pnpm:latest','npm') + $passArgs + @('--ignore-scripts') + $storeFlag
        & docker @p1
        $rc = $LASTEXITCODE

        # Known-malware check on the tree phase 1 resolved, before any package
        # code runs. A hit discards the sandbox: nothing is built or copied back.
        if ($rc -eq 0 -and -not (_Safe_Pkg_Malware_Scan (Join-Path $tmpDir 'package-lock.json'))) { $rc = 1 }

        if ($rc -eq 0) {
            $manifests = @('package.json','package-lock.json')
            _Safe_Pkg_Copy_Files -From $tmpDir -To $snapDir -RelPaths $manifests

            # CVE audit on the resolved tree, after the snapshot and before any
            # build script. A block discards the sandbox like a malware hit does.
            if (-not (_Safe_Pkg_Audit npm 'package-lock.json' $snapDir $tmpDir)) { $rc = 1 }
        }

        if ($rc -eq 0 -and $passArgs[0] -notin @('uninstall','un')) {
            if (-not (_Safe_Pkg_Npm_Host_Builds -TmpDir $tmpDir -Hardening (_Safe_Pkg_Hardening) -UserFlags $userFlags -TokenEnv $tokenEnv)) { $rc = 1 }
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
                @('-v',"$($tmpDir):/app",'-w','/app','safe-pnpm:latest','npm','rebuild') + $storeFlag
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

# npx fetches a package and runs it. Same OSV check as `npm exec`, then native.
# Escape hatch: npx.cmd.
function global:npx {
    if (-not (_Safe_Pkg_Runner_Check -Manager npx -PassArgs $args)) { $global:LASTEXITCODE = 1; throw 'safe-pnpm: command refused' }
    $npxExe = (_Safe_Pkg_Native_Exe npx)
    _Safe_Pkg_Run_Native $npxExe $args
}
