# Never run against a developer's profile.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'Installer tests require a disposable GitHub-hosted Windows runner.'
}
$pkg = Get-Content -LiteralPath package.json -Raw | ConvertFrom-Json
$old = Resolve-Path -LiteralPath '.test-build/baseline/release-0.9.8/LLM-Wiki-0.9.8-x64-Setup.exe'
$new = Resolve-Path -LiteralPath (Join-Path $pkg.build.directories.output "LLM-Wiki-$($pkg.version)-x64-Setup.exe")
$target = Join-Path $env:RUNNER_TEMP ('Setup-' + [guid]::NewGuid().ToString() + '\LLM Wiki')
$app = Join-Path $target 'LLM Wiki.exe'
$uninstaller = Join-Path $target 'Uninstall LLM Wiki.exe'
$shortcuts = @('DesktopDirectory','Programs') | ForEach-Object {
    Join-Path ([Environment]::GetFolderPath($_)) ($pkg.build.nsis.shortcutName + '.lnk')
}
$profilePath = Join-Path $env:APPDATA $pkg.name
foreach ($path in @($target,$profilePath,'.test-build/work/installer-test') + $shortcuts) {
    if (Test-Path -LiteralPath $path) { throw "Not a clean test VM: $path" }
}
if (Get-Process -Name 'LLM Wiki' -ErrorAction SilentlyContinue) { throw 'LLM Wiki is running' }
foreach ($key in @('HKCU:\Software','HKLM:\Software','HKLM:\Software\WOW6432Node')) {
    $list = Get-ItemProperty -Path "$key\Microsoft\Windows\CurrentVersion\Uninstall\*" -ErrorAction SilentlyContinue
    if ($list | Where-Object { $_.DisplayName -like '*LLM Wiki*' }) { throw 'Existing install detected' }
}
function Invoke-TestInstaller([string] $File, [string] $Arguments) {
    $process = Start-Process -FilePath $File -ArgumentList $Arguments -WindowStyle Hidden -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw "Installer exited with $($process.ExitCode)" }
}
$expected = @($app,$uninstaller) + $shortcuts
function Assert-TestInstallation {
    foreach ($path in $expected) {
        if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "Missing: $path" }
    }
    if ((Get-Item -LiteralPath $target).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected install link' }
    # Read Unicode .lnk names through Explorer. WScript.Shell can return an
    # empty TargetPath on hosts whose system code page cannot encode the name.
    $shell = New-Object -ComObject Shell.Application
    foreach ($link in $shortcuts) {
        $folder = $shell.NameSpace([IO.Path]::GetDirectoryName($link))
        $entry = $folder.ParseName([IO.Path]::GetFileName($link))
        if (-not $entry.IsLink) { throw "Not a Windows shortcut: $link" }
        $destination = $entry.GetLink.Path
        if (-not $destination -or -not (Test-Path -LiteralPath $destination -PathType Leaf)) {
            throw "Invalid shortcut: $link -> '$destination', expected '$app'"
        }
        # Resolve short and long Windows names before comparing the executable.
        node -e "const fs=require('node:fs'); const [a,b]=process.argv.slice(1).map(p=>fs.realpathSync.native(p).toLowerCase()); if(a!==b)process.exit(1)" $destination $app
        if ($LASTEXITCODE) { throw "Shortcut mismatch: $link -> '$destination', expected '$app'" }
        Write-Output "Verified shortcut: $link -> $destination"
    }
}
# NSIS requires the unquoted /D argument last, including when the path contains spaces.
Write-Output 'Clean installation and removal of current build'
Invoke-TestInstaller $new.Path "/S /currentuser /D=$target"
Assert-TestInstallation
Invoke-TestInstaller $uninstaller '/S /currentuser'
foreach ($path in $expected) {
    if (Test-Path -LiteralPath $path) { throw "Fresh uninstall left $path" }
}
Write-Output 'Install 0.9.8 and prepare an example library'
Invoke-TestInstaller $old.Path "/S /currentuser /D=$target"
Assert-TestInstallation
node scripts/test-setup.mjs --seed $app
if ($LASTEXITCODE) { throw 'Failed to prepare 0.9.8' }
Write-Output 'Upgrade in place and verify example library and credentials'
Invoke-TestInstaller $new.Path "/S /currentuser /D=$target"
Assert-TestInstallation
node scripts/test-setup.mjs --verify $app
if ($LASTEXITCODE) { throw 'Failed to verify upgrade' }
$preserve = @((Join-Path $profilePath 'settings.json')) + @(Get-ChildItem -LiteralPath '.test-build/work/installer-test/示例 知识库' -Recurse -Filter '*.md' | Select-Object -ExpandProperty FullName)
$before = Get-FileHash -LiteralPath $preserve
if ($before.Count -lt 7) { throw 'Missing test fixtures' }
Invoke-TestInstaller $uninstaller '/S /currentuser'
foreach ($path in $expected) {
    if (Test-Path -LiteralPath $path) { throw "Uninstall left $path" }
}
foreach ($file in $before) {
    if ((Get-FileHash -LiteralPath $file.Path).Hash -ne $file.Hash) { throw 'User data changed during uninstall' }
}
Write-Output 'PASS Windows install, shortcuts, upgrade, protected key, uninstall and data preservation'
