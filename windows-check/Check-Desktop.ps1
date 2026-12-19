# Read-only package compatibility check. No HAPI or Codex commands are invoked.
$ErrorActionPreference = 'Stop'
$expected = 'OpenAI.Codex_26.1215.2850.0_x64__2p2nqsd0c76g0'
$packages = @(Get-AppxPackage -Name OpenAI.Codex)
if ($packages.Count -ne 1) { throw 'No unique Windows desktop app' }
$pkg = $packages[0]
$running = @(Get-Process -Name ChatGPT -ErrorAction SilentlyContinue).Count
if ($pkg.PackageFullName -ne $expected -or $pkg.Publisher -ne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B' -or $pkg.IsDevelopmentMode -or $pkg.Status -ne 'Ok' -or $pkg.SignatureKind -ne 'Store') {
    throw ('Unsupported package: ' + $pkg.Version.ToString() + ' ' + $pkg.Architecture.ToString() + '. Leave all apps unchanged.')
}
$files = @{
  'AppxManifest.xml'='5a84cd009f26bfca7a19d11412ec169eb6dd74d16db6f5aa90ad22d228d6fb7f'
  'app\ChatGPT.exe'='b21d85ce8491691393e66eaf99e82cce40ef4c7c91920af28ff720f9c2f9f8a3'
  'app\resources\app.asar'='636b51878dab139640cfa0ec43fec228f7db9db53ced572a3db8e188374afee0'
  'app\resources\codex.exe'='3f3cf63676a1904bdaeebd3cfa55e6d112f81b3612f4eb1244ac6995a488a9bd'
}
foreach ($file in $files.Keys) {
    $local = Join-Path $pkg.InstallLocation $file
    if ((Get-FileHash -LiteralPath $local -Algorithm SHA256).Hash -ne $files[$file]) { throw 'Desktop file validation failed. Leave apps unchanged.' }
}
[PSCustomObject]@{ DesktopVersion = $pkg.Version.ToString(); Architecture = $pkg.Architecture.ToString(); Compatible = $true; ExistingWindowProcess = ($running -gt 0) }
