@echo off
rem Abre Planificacion en esta computadora: base local, carpeta de entradas y escenarios automaticos. Ver docs\local.md
title Planificacion local - no cierre esta ventana
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8
chcp 65001 >nul
if not exist ".venv\Scripts\python.exe" (
  echo Preparando Python por primera vez...
  python -m venv .venv && .venv\Scripts\python -m pip install -q -r requirements.txt -r requirements-dev.txt
)
.venv\Scripts\python -c "import extract_msg" 2>nul || .venv\Scripts\python -m pip install -q -r requirements-local.txt
if not exist "tools\local\node_modules" (
  echo Instalando la base local por primera vez...
  call npm ci --prefix tools\local --no-audit --no-fund
)
.venv\Scripts\python tools\dev_server.py --local --abrir %*
if errorlevel 1 pause
