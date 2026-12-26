param([string]$Installer)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (-not $Installer) { $Installer = Join-Path $root '.build\release\LabCompute-Setup-x64.exe' }
$setupPath = (Resolve-Path -LiteralPath $Installer).Path
$parent = if ($env:LABCOMPUTE_TEST_TMP) { $env:LABCOMPUTE_TEST_TMP } else { [IO.Path]::GetTempPath() }
$scratch = Join-Path $parent ('desktop-window-test-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($scratch)
Add-Type -AssemblyName System.IO.Compression.FileSystem
$setup = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes($setupPath))
$stream = $setup.GetManifestResourceStream('workspace.zip')
$zip = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Read)
try {
    foreach ($entry in $zip.Entries) {
        if (-not $entry.Name -or $entry.Name -cne $entry.FullName) { throw 'Invalid installer entry' }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $scratch $entry.Name))
    }
} finally { $zip.Dispose(); $stream.Dispose() }
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$exe = Join-Path $scratch 'DesktopEditorWindowTest.exe'
& $csc /nologo /target:exe /platform:x64 /codepage:65001 "/win32manifest:$root\desktop\windows\app.manifest" "/out:$exe" /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll "/reference:$scratch\Microsoft.Web.WebView2.Core.dll" "/reference:$scratch\Microsoft.Web.WebView2.WinForms.dll" (Join-Path $PSScriptRoot DesktopEditorWindowTest.cs)
if ($LASTEXITCODE) { throw 'Native window test compilation failed.' }
$priorExe = $env:LABCOMPUTE_NATIVE_TEST_EXE
try {
    $env:LABCOMPUTE_NATIVE_TEST_EXE = $exe
    & node (Join-Path $PSScriptRoot native-desktop-editor.cjs)
    if ($LASTEXITCODE) { throw 'Native desktop window verification failed.' }
} finally { $env:LABCOMPUTE_NATIVE_TEST_EXE = $priorExe }
