# Run one or more codex exec calls in parallel. Each -Prompts entry is a UTF-8 prompt file; logs go to ..\_runs\<Tag>\<name>.
param([Parameter(Mandatory)][string[]]$Prompts, [Parameter(Mandatory)][string]$Tag, [string]$Effort = 'high', [string]$Sandbox = 'workspace-write')
$ErrorActionPreference = 'Stop'
$c = Get-ChildItem "C:\Program Files\WindowsApps" -Directory -Filter "OpenAI.Codex_*" | Sort-Object Name | Select-Object -Last 1
if (-not $c) { throw 'Codex App not found under C:\Program Files\WindowsApps' }
$codex = Join-Path $c.FullName "app\resources\codex.exe"
if (-not (Test-Path -LiteralPath $codex)) { throw "codex.exe missing: $codex" }
$repo = (Resolve-Path "$PSScriptRoot\..\..\..").Path
$logs = Join-Path $PSScriptRoot "..\_runs\$Tag"
New-Item -ItemType Directory -Force $logs | Out-Null
$jobs = foreach ($pp in $Prompts) {
  $item = Get-Item -LiteralPath $pp -Force
  if ($item.LinkType) { throw "links not allowed: $pp" }
  $pf = [IO.Path]::GetFullPath($item.FullName)
  $root = [IO.Path]::GetFullPath($PSScriptRoot.TrimEnd('\') + '\')
  if (-not $pf.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { throw "prompt outside $root : $pf" }
  $name = [IO.Path]::GetFileNameWithoutExtension($pf)
  Start-Job -Name $name -ArgumentList $codex,$repo,$pf,$logs,$name,$Effort,$Sandbox -ScriptBlock {
    param($codex,$repo,$pf,$logs,$name,$Effort,$Sandbox)
    Set-Location $repo
    "start $(Get-Date -Format o)" | Out-File "$logs\$name.status"
    $cargs = @('exec','-m','gpt-6.2-astra','-c',"model_reasoning_effort=$Effort",'-c','approval_policy=never','-s',$Sandbox,'-c','windows.sandbox=unelevated','-C',"`"$repo`"",'-o',"`"$logs\final-$name.md`"",'-')
    $p = Start-Process -FilePath $codex -ArgumentList $cargs -RedirectStandardInput $pf -RedirectStandardOutput "$logs\run-$name.log" -RedirectStandardError "$logs\err-$name.log" -NoNewWindow -Wait -PassThru
    "end $(Get-Date -Format o) exit $($p.ExitCode)" | Out-File -Append "$logs\$name.status"
  }
}
$jobs | Wait-Job | Out-Null
Get-Content "$logs\*.status"
