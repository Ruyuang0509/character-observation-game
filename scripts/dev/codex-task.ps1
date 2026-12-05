# Run Codex on a brief, then ALWAYS commit and push whatever it produced, before any review.
# Usage (inside a worktree):
#   .\scripts\dev\codex-task.ps1 -Task provider -Brief docs\dev\briefs\provider-anthropic.md
param(
  [Parameter(Mandatory = $true)][string]$Task,
  [Parameter(Mandatory = $true)][string]$Brief,
  [string]$Model = "gpt-5.6-sol",
  # Windows: the elevated sandbox needs codex-windows-sandbox-setup.exe, which is often missing;
  # the unelevated sandbox still confines writes. Network is on so Codex can npm install.
  [string[]]$CodexArgs = @(
    "--sandbox", "workspace-write",
    "-c", "windows.sandbox=unelevated",
    "-c", "sandbox_workspace_write.network_access=true"
  ),
  [switch]$NoPush
)
$ErrorActionPreference = "Continue"
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)  # prompt is piped to codex as UTF-8
$repo = (git rev-parse --show-toplevel).Trim()
Set-Location $repo
# The wrapper commits everything Codex leaves behind, so it must start from a clean tree:
# otherwise unrelated local edits would be committed and pushed under the Codex label.
if (-not [string]::IsNullOrWhiteSpace((git status --porcelain))) {
  Write-Error "Working tree is not clean; commit or set aside local changes before a Codex run."
  exit 2
}
$runDir = Join-Path $repo ".codex-run\$Task"
New-Item -ItemType Directory -Force -Path $runDir | Out-Null
$statusPath = Join-Path $runDir "status.json"
$branch = (git rev-parse --abbrev-ref HEAD).Trim()

function Write-Status([hashtable]$s) { $s | ConvertTo-Json | Set-Content -Encoding utf8 $statusPath }

$status = @{
  task = $Task; brief = $Brief; model = $Model; branch = $branch
  state = "running"; started_at = (Get-Date).ToString("o"); pid = $PID
}
Write-Status $status

$prompt = @"
Read $Brief and implement it in this repository. Stay inside the folders the brief allows.
Run the tests the brief lists and fix failures. Do not run git commands; the wrapper commits for you.
When you finish, print a short summary: what you built, test results, anything left undone.
"@

$log = Join-Path $runDir "codex.log"
$last = Join-Path $runDir "last-message.md"
$prompt | codex exec -m $Model @CodexArgs -C $repo --output-last-message $last - *>&1 | Tee-Object -FilePath $log
$exit = $LASTEXITCODE

# Commit first, review later: nothing Codex wrote can be lost to a stalled review step.
git add -A -- . ":(exclude).codex-run"
$changed = -not [string]::IsNullOrWhiteSpace((git diff --cached --name-only))
$commit = $null
if ($changed) {
  git commit -q -m "WIP(codex): $Task [exit $exit]" -m "Unreviewed Codex output from $Brief ($Model)."
  $commit = (git rev-parse --short HEAD).Trim()
  if (-not $NoPush) {
    for ($i = 1; $i -le 4; $i++) {
      git push -u origin $branch
      if ($LASTEXITCODE -eq 0) { break }
      Start-Sleep -Seconds ([math]::Pow(2, $i))
    }
  }
}

$status.state = $(if ($exit -eq 0) { "done" } else { "failed" })
$status.exit_code = $exit
$status.finished_at = (Get-Date).ToString("o")
$status.commit = $commit
$status.changed = $changed
Write-Status $status
Write-Output "Codex $($status.state) (exit $exit); commit: $commit; status: $statusPath"
exit $exit
