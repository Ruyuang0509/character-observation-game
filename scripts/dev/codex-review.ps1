# Second-opinion review by GPT of the current branch against a base.
# Usage: .\scripts\dev\codex-review.ps1 -Base origin/claude/project-thread-h7n99l
param(
  [Parameter(Mandatory = $true)][string]$Base,
  [string]$Model = "gpt-5.6-sol",
  [string[]]$CodexArgs = @("--sandbox", "read-only", "-c", "windows.sandbox=unelevated")
)
$ErrorActionPreference = "Continue"
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$repo = (git rev-parse --show-toplevel).Trim()
Set-Location $repo
$runDir = Join-Path $repo ".codex-run"
New-Item -ItemType Directory -Force -Path $runDir | Out-Null
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$out = Join-Path $runDir "review-$stamp.md"

$prompt = @"
Review the changes on this branch: run ``git diff $Base...HEAD`` to see them.
Look for correctness bugs, missed requirements from any brief under docs/dev/briefs/, untested paths, and security problems (API keys, logging secrets).
List findings most severe first. For each: file:line, what is wrong, why it matters, a suggested fix. Say plainly if you found nothing serious.
Do not edit files.
"@
$log = Join-Path $runDir "review-$stamp.log"
$prompt | codex exec -m $Model @CodexArgs -C $repo --output-last-message $out - *>&1 | Set-Content -Encoding utf8 $log
$exit = $LASTEXITCODE
Write-Output "Review (exit $exit) written to $out; log: $log"
exit $exit
