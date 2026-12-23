$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Write-Host 'Не найден Node.js. Установите Node.js 24 LTS или новее: https://nodejs.org/' -ForegroundColor Red
  exit 1
}

Write-Host 'Запуск КорпВики…' -ForegroundColor Cyan
& $node.Source server/index.mjs
