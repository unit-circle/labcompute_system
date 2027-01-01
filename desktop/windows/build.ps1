param([string]$OutputDirectory,[string]$StageDirectory)
$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
if (-not $OutputDirectory) {$OutputDirectory=Join-Path $projectRoot '.build\release'}
$stage = if($StageDirectory){$StageDirectory}else{Join-Path $projectRoot '.build\desktop'}
$cache = Join-Path $projectRoot '.build\webview2'
foreach($dir in @($stage,$cache,$OutputDirectory)){[void][IO.Directory]::CreateDirectory($dir)}
$version='1.0.4370.26'
$package=Join-Path $cache ("microsoft.web.webview2.$version.nupkg")
if(-not (Test-Path -LiteralPath $package)){
    Invoke-WebRequest -UseBasicParsing -Uri "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg" -OutFile $package
}
if((Get-FileHash -LiteralPath $package).Hash -ne '1C0DACAC84B70109B3FD42F90C53A0BA942ABC3A87590D7A4E0CCD86E4A06CF4'){throw 'WebView2 package checksum mismatch'}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip=[IO.Compression.ZipFile]::OpenRead($package)
$members=[ordered]@{
    'lib/net462/Microsoft.Web.WebView2.Core.dll'='Microsoft.Web.WebView2.Core.dll'
    'lib/net462/Microsoft.Web.WebView2.WinForms.dll'='Microsoft.Web.WebView2.WinForms.dll'
    'runtimes/win-x64/native/WebView2Loader.dll'='WebView2Loader.dll'
    'LICENSE.txt'='WebView2-LICENSE.txt'
}
try {
    foreach($member in $members.Keys) {
        [IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry($member),(Join-Path $stage $members[$member]),$true)
    }
} finally {$zip.Dispose()}
# Reuse the portal's folded green brandmark at Windows icon sizes.
Add-Type -AssemblyName System.Drawing
$iconPath=Join-Path $stage 'labcompute.ico'
$pngs=@()
foreach($size in @(16,32,48,64,128,256)){
    $bmp=[Drawing.Bitmap]::new($size,$size)
    $g=[Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode=[Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.ScaleTransform($size/64.0,$size/64.0)
    $g.Clear([Drawing.Color]::FromArgb(20,25,22))
    foreach($y in @(32,22,12)){
        $pts=[Drawing.Point[]]@([Drawing.Point]::new(8,$y+12),[Drawing.Point]::new(33,$y),[Drawing.Point]::new(56,$y+12),[Drawing.Point]::new(32,$y+24))
        $brush=[Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(187+([int]$y%12),224,150))
        $g.FillPolygon($brush,$pts);$brush.Dispose()
    }
    $m=[IO.MemoryStream]::new();$bmp.Save($m,[Drawing.Imaging.ImageFormat]::Png)
    $pngs+=,[pscustomobject]@{Size=$size;Bytes=$m.ToArray()}
    $m.Dispose();$g.Dispose();$bmp.Dispose()
}
$writer=[IO.BinaryWriter]::new([IO.File]::Create($iconPath))
try{
    $writer.Write([uint16]0);$writer.Write([uint16]1);$writer.Write([uint16]$pngs.Count)
    $offset=6+16*$pngs.Count
    foreach($p in $pngs){$edge=[byte]($p.Size%256);$writer.Write($edge);$writer.Write($edge);$writer.Write([byte]0);$writer.Write([byte]0);$writer.Write([uint16]1);$writer.Write([uint16]32);$writer.Write([uint32]$p.Bytes.Length);$writer.Write([uint32]$offset);$offset+=$p.Bytes.Length}
    foreach($p in $pngs){$writer.Write([byte[]]$p.Bytes)}
}finally{$writer.Dispose()}
$csc=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$exe=Join-Path $stage 'LabCompute.exe'
$common=@('/nologo','/optimize+','/target:winexe','/platform:x64','/codepage:65001',"/win32icon:$iconPath","/win32manifest:$(Join-Path $PSScriptRoot app.manifest)",'/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll')
$sshFiles=@(& python -B (Join-Path $PSScriptRoot 'ssh-dependencies.py') $stage (Join-Path $projectRoot '.build/sshnet'))
if($LASTEXITCODE){throw 'SSH dependency verification failed'}
$redirects=@(foreach($name in $sshFiles){if($name.EndsWith('.dll')){$asm=[Reflection.AssemblyName]::GetAssemblyName((Join-Path $stage $name));$token=[BitConverter]::ToString($asm.GetPublicKeyToken()).Replace('-','').ToLowerInvariant();'<dependentAssembly><assemblyIdentity name="'+$asm.Name+'" publicKeyToken="'+$token+'" culture="neutral"/><bindingRedirect oldVersion="0.0.0.0-'+$asm.Version+'" newVersion="'+$asm.Version+'"/></dependentAssembly>'}})
[IO.File]::WriteAllText((Join-Path $stage 'LabCompute.exe.config'),'<configuration><runtime><assemblyBinding xmlns="urn:schemas-microsoft-com:asm.v1">'+($redirects -join '')+'</assemblyBinding></runtime></configuration>')
$files=@('Invitation.cs','Desktop.cs','DesktopInstance.cs','InstallLocations.cs','SshWorkspace.cs','ProjectLink.cs','NetworkSettings.cs','DesktopFrontend.cs','AiSettings.cs','AiBridge.cs','Completion.cs','ChassisPower.cs','ChassisPowerDialog.cs','WorkspacePower.cs','ChassisVault.cs','WorkspaceQuickPower.cs','SystemShutdownDialog.cs','SystemShutdown.cs','AppVersion.cs','DesktopUpdate.cs','WorkspaceUpdate.cs') | ForEach-Object {Join-Path $PSScriptRoot $_}
& $csc @common "/resource:$(Join-Path $PSScriptRoot 'PowerGesture.js'),PowerGesture.js" "/reference:$(Join-Path $stage 'Renci.SshNet.dll')" "/out:$exe" '/reference:System.Web.Extensions.dll' '/reference:System.Security.dll' '/reference:System.Net.Http.dll' '/reference:System.IO.Compression.dll' "/reference:$(Join-Path $stage 'Microsoft.Web.WebView2.WinForms.dll')" "/reference:$(Join-Path $stage 'Microsoft.Web.WebView2.Core.dll')" @files
if($LASTEXITCODE){throw 'Desktop compilation failed'}
$frontend=Join-Path $stage 'front-end.zip'
& python -B (Join-Path $PSScriptRoot 'package-frontend.py') --output $frontend
if($LASTEXITCODE){throw 'Desktop frontend packaging failed'}
$payload=Join-Path $stage 'workspace.zip'
$z=[IO.Compression.ZipArchive]::new([IO.File]::Create($payload),[IO.Compression.ZipArchiveMode]::Create)
try {foreach($name in @('LabCompute.exe','LabCompute.exe.config','front-end.zip')+@($members.Values)+$sshFiles){[void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($z,(Join-Path $stage $name),$name)}}
finally{$z.Dispose()}
$out=Join-Path $OutputDirectory 'LabCompute-Setup-x64.exe'
& $csc @common "/out:$out" "/resource:$payload,workspace.zip" '/reference:System.IO.Compression.dll' '/reference:System.IO.Compression.FileSystem.dll' (Join-Path $PSScriptRoot 'Setup.cs') (Join-Path $PSScriptRoot 'InstallLocations.cs') (Join-Path $PSScriptRoot 'AppVersion.cs')
if($LASTEXITCODE){throw 'Installer compilation failed'}
Get-Item -LiteralPath $out | Select-Object FullName,Length
