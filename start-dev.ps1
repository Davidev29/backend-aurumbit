# start-dev.ps1 - sobe o ambiente de desenvolvimento (SQLite + apps via pnpm/turbo)
#
# Uso: powershell -ExecutionPolicy Bypass -File .\start-dev.ps1 [-SkipMigrate]
#
# O banco e a fila sao o mesmo arquivo SQLite (prisma/sqlite/aurumbit.db):
# nenhum servico externo e necessario.
# Ctrl+C encerra todos os apps.

param(
  [switch]$SkipMigrate
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

if (-not (Test-Path .env)) {
  Copy-Item .env.example .env
  Write-Host '[INFO] .env criado de .env.example (revise os segredos locais).'
}

Write-Host '[INFO] pnpm install...'
pnpm install --frozen-lockfile
if ($LASTEXITCODE -ne 0) { throw 'pnpm install falhou' }

Write-Host '[INFO] Prisma Client (SQLite)...'
pnpm sqlite:generate
if ($LASTEXITCODE -ne 0) { throw 'sqlite:generate falhou' }

if (-not $SkipMigrate) {
  Write-Host '[INFO] migrations SQLite...'
  pnpm exec prisma migrate deploy --schema prisma/sqlite/schema.prisma
  if ($LASTEXITCODE -ne 0) { throw 'migrate deploy falhou' }
}

Write-Host '[INFO] subindo apps (api :3000, admin :3001, portal :3002, workers) - Ctrl+C para tudo'
pnpm dev
