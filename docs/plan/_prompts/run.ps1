param([string[]]$Roles = @('product','spec','behaviour','roadmap','qa'), [string]$Extra = '', [string]$Tag = 'r1')
$ErrorActionPreference = 'Continue'
$c = Get-ChildItem "C:\Program Files\WindowsApps" -Directory -Filter "OpenAI.Codex_*" | Sort-Object Name | Select-Object -Last 1
if (-not $c) { throw 'Codex App not found under C:\Program Files\WindowsApps' }
$codex = Join-Path $c.FullName "app\resources\codex.exe"
if (-not (Test-Path -LiteralPath $codex)) { throw "codex.exe missing: $codex" }
$here = $PSScriptRoot
$repo = (Resolve-Path "$here\..\..\..").Path
$logs = Join-Path $here "..\_runs\$Tag"
New-Item -ItemType Directory -Force $logs | Out-Null
$jobs = foreach ($r in $Roles) {
  $prompt = (Get-Content "$here\factsheet.md" -Raw -Encoding utf8) + "`n`n" + (Get-Content "$here\role-$r.md" -Raw -Encoding utf8)
  if ($Extra) { $prompt += "`n`n" + (Get-Content "$here\$Extra" -Raw -Encoding utf8) }
  $pf = Join-Path $logs "prompt-$r.md"
  [IO.File]::WriteAllText($pf, $prompt, [Text.UTF8Encoding]::new($false))
  Start-Job -Name $r -ArgumentList $codex,$repo,$pf,$logs,$r -ScriptBlock {
    param($codex,$repo,$pf,$logs,$r)
    Set-Location $repo
    "start $(Get-Date -Format o)" | Out-File "$logs\$r.status"
    # Stdin/stdout go file-to-process as raw bytes, so UTF-8 survives (piping a string re-encodes it).
    $cargs = @('exec','-m','gpt-6.2-astra','-c','model_reasoning_effort=max','-c','approval_policy=never','-s','workspace-write','-c','windows.sandbox=unelevated','-C',"`"$repo`"",'-o',"`"$logs\final-$r.md`"",'-')
    $p = Start-Process -FilePath $codex -ArgumentList $cargs -RedirectStandardInput $pf -RedirectStandardOutput "$logs\run-$r.log" -RedirectStandardError "$logs\err-$r.log" -NoNewWindow -Wait -PassThru
    "end $(Get-Date -Format o) exit $($p.ExitCode)" | Out-File -Append "$logs\$r.status"
  }
}
$jobs | Wait-Job | Out-Null
Get-Content "$logs\*.status"
