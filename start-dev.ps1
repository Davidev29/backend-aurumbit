# start-dev.ps1 - Sobe o backend SEM Docker (Postgres nativo + apps via pnpm).
#
# Pre-requisitos (uma vez):
#   1. Postgres 16 instalado (EDB installer) com psql no PATH
#   2. Banco criado: psql -U aurum -d postgres -c "CREATE DATABASE aurumbit;"
#      (ou rode deploy/init-dbs.sh + init-consolidated.sql)
#   3. .env preenchido (gen-dev-env.sh) e segredos dev gerados
#
# Uso: powershell -ExecutionPolicy Bypass -File .\start-dev.ps1
#      [-SkipInfra] [-NoWorkers] [-NoPortal]
param(
  [switch]$SkipInfra,
  [switch]$NoWorkers,
  [switch]$NoPortal
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

# ---------- preflight ----------
$pg = Get-Command psql -ErrorAction SilentlyContinue
if (-not $pg) { Write-Host "[ERRO] psql nao encontrado no PATH. Instale o Postgres nativo." -ForegroundColor Red; exit 1 }

# checa se Postgres responde
$pgOk = $false
try { psql -h localhost -p 5432 -U aurum -d aurumbit -c "SELECT 1" -t -A 2>$null | Out-Null; if ($LASTEXITCODE -eq 0) { $pgOk = $true } } catch { }
if (-not $pgOk) {
  Write-Host "[AVISO] Postgres nao responde em localhost:5432/aurumbit. Suba o servico e rode deploy/init-dbs.sh antes." -ForegroundColor Yellow
}

# ---------- apps ----------
$procs = @()
function Start-App($name, $dir, $cmd) {
  Write-Host "[INFO] subindo $name ..." -ForegroundColor Cyan
  $p = Start-Process -FilePath "powershell.exe" -ArgumentList "-NoProfile","-Command","Set-Location '$dir'; $cmd" -PassThru
  return $p
}

$apiProc = Start-App "api" "$Root\apps\api" "npm run start:dev"
$procs += $apiProc
Start-Sleep -Seconds 3

if (-not $NoWorkers) {
  $wProc = Start-App "workers" "$Root\apps\workers" "npm run start:dev"
  $procs += $wProc
}

$adminProc = Start-App "admin" "$Root\apps\admin" "npm run dev"
$procs += $adminProc

if (-not $NoPortal) {
  $portalProc = Start-App "portal" "$Root\apps\portal" "npm run dev"
  $procs += $portalProc
}

Write-Host ""
Write-Host "Servicos no ar (Ctrl+C para parar todos):" -ForegroundColor Green
Write-Host "  API     http://localhost:3000"
Write-Host "  ADMIN   http://localhost:3000 (dev) -> http://localhost:3001 em prod"
Write-Host "  PORTAL  http://localhost:3002"
Write-Host ""

try {
  while ($true) { Start-Sleep -Seconds 1 }
} finally {
  foreach ($p in $procs) {
    if ($p -and -not $p.HasExited) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
  }
  Write-Host "Servicos parados." -ForegroundColor DarkGray
}
