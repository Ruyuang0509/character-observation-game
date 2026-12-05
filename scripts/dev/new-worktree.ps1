# Create an isolated worktree so one Codex run never shares a folder with another.
# Usage: .\scripts\dev\new-worktree.ps1 -Name provider -Base claude/project-thread-h7n99l
param(
  [Parameter(Mandatory = $true)][string]$Name,
  [string]$Base = "master",
  [string]$Branch = "codex/$Name",
  [switch]$Install
)
$ErrorActionPreference = "Stop"
$repo = (git rev-parse --show-toplevel).Trim()
$root = Join-Path (Split-Path $repo -Parent) "cog-wt"
$path = Join-Path $root $Name
if (Test-Path $path) { throw "Worktree already exists: $path" }
New-Item -ItemType Directory -Force -Path $root | Out-Null

git -C $repo fetch origin $Base
git -C $repo worktree add -b $Branch $path "origin/$Base"
if ($LASTEXITCODE -ne 0) { throw "git worktree add failed" }

if ($Install) {
  Push-Location $path
  # --ignore-scripts: better-sqlite3 ships win32 prebuilds, but npm's default install step
  # runs node-gyp, which fails on machines without Visual Studio build tools.
  try {
    npm ci --ignore-scripts
    if ($LASTEXITCODE -ne 0) { throw "npm ci failed" }
  } finally { Pop-Location }
}
Write-Output "Worktree: $path"
Write-Output "Branch:   $Branch (from origin/$Base)"
