$ErrorActionPreference = 'Stop'
$target = Join-Path $env:LOCALAPPDATA 'Programs\Python\Python312'
$exe = Join-Path $target 'python.exe'
if (Test-Path -LiteralPath $exe) {
    & $exe -c "import sys,venv; assert sys.version_info[:2]==(3,12) and sys.maxsize>2**32"
    if ($LASTEXITCODE -eq 0) { exit 0 }
}
$setup = Join-Path $env:TEMP ("SubVideo-" + [Guid]::NewGuid() + ".exe")
try {
    $ProgressPreference = 'SilentlyContinue'
    Invoke-WebRequest -UseBasicParsing -Uri 'https://www.python.org/ftp/python/3.12.10/python-3.12.10-amd64.exe' -OutFile $setup
    $signature = Get-AuthenticodeSignature -LiteralPath $setup
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'CN=Python Software Foundation(?:,|$)') {
        throw 'Python installer signature verification failed.'
    }
    $result = Start-Process -FilePath $setup -ArgumentList "/quiet InstallAllUsers=0 TargetDir=`"$target`" Include_launcher=0 Include_test=0 Include_pip=1 PrependPath=0 AssociateFiles=0 Shortcuts=0" -Wait -PassThru -WindowStyle Hidden
    if ($result.ExitCode -ne 0 -or !(Test-Path -LiteralPath $exe)) { throw "Python setup failed: $($result.ExitCode)" }
} finally {
    if (Test-Path -LiteralPath $setup) { Remove-Item -LiteralPath $setup }
}
