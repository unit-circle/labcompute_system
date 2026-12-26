param([switch]$CheckOfficialFeed, [string]$PreviousInstaller, [string]$InstallerPath)
$ErrorActionPreference='Stop'
$packages=@()
if($PreviousInstaller -or $InstallerPath) {
    if(-not $PreviousInstaller -or -not $InstallerPath) { throw 'Supply both local installer paths.' }
    $packages=@((Resolve-Path -LiteralPath $PreviousInstaller).Path,(Resolve-Path -LiteralPath $InstallerPath).Path)
}
$src=Join-Path $PSScriptRoot '..\desktop\windows'
# The released v0.1.13 installer still uses legacy Win32 paths and very long NuGet filenames.
$dir=Join-Path ([IO.Path]::GetTempPath()) ('lc-'+[Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($dir)
$csc=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$stub=Join-Path $dir 'InstallerStub.cs'
$stubExe=Join-Path $dir 'InstallerStub.exe'
$test=Join-Path $dir 'UpdateTest.exe'
$installer=Join-Path $dir 'InstallerTest.exe'
try {
    @'
using System;
using System.Reflection;
[assembly: AssemblyProduct("LabCompute")]
[assembly: AssemblyVersion("10.0.0.0")]
[assembly: AssemblyInformationalVersion("10.0.0")]
static class Stub {
    static int Main(string[] args) {
        int id;
        return args.Length==2 && args[0]=="--update-from" && Int32.TryParse(args[1],out id) && id>0 ? 0 : 1;
    }
}
'@ | Set-Content -Encoding utf8 -LiteralPath $stub
    & $csc /nologo /target:exe /platform:x64 "/out:$stubExe" $stub
    if($LASTEXITCODE){throw 'Failed to compile test fixture'}
    & $csc /nologo /target:exe /platform:x64 /codepage:65001 "/out:$test" /reference:System.Net.Http.dll /reference:System.Web.Extensions.dll (Join-Path $src 'AppVersion.cs') (Join-Path $src 'DesktopUpdate.cs') (Join-Path $PSScriptRoot 'DesktopUpdateTest.cs')
    if($LASTEXITCODE){throw 'Failed to compile update test'}
    & $test
    if($LASTEXITCODE){throw 'Update checks failed'}
    & $csc /nologo /target:exe /main:DesktopInstallerTest /platform:x64 /codepage:65001 "/out:$installer" /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll (Join-Path $src 'Setup.cs') (Join-Path $src 'InstallLocations.cs') (Join-Path $PSScriptRoot 'DesktopInstallerTest.cs')
    if($LASTEXITCODE){throw 'Failed to compile installer test'}
    & $installer @packages
    if($LASTEXITCODE){throw 'Installer test failed'}
    if($CheckOfficialFeed){
        & $test '--feed-only'
        if($LASTEXITCODE){throw 'Official release metadata check failed'}
    }
} finally {
    foreach($file in @($stub,$stubExe,$test,$installer)){[IO.File]::Delete($file)}
    $fixture=Join-Path $dir 'InstallerFixture'
    if(Test-Path -LiteralPath $fixture) {
        $resolved=(Resolve-Path -LiteralPath $fixture).Path
        if($resolved -ne (Join-Path (Resolve-Path -LiteralPath $dir).Path 'InstallerFixture')){throw 'Unexpected test path'}
        Remove-Item -Recurse -Force -LiteralPath $resolved
    }
    $updates=Join-Path $dir 'Updates'
    if([IO.Directory]::Exists($updates)){[IO.Directory]::Delete($updates)}
    [IO.Directory]::Delete($dir)
}
