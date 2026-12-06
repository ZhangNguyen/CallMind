@echo off
REM Double-click: live step-0 style + Jev runs for the graph recommender. Default: pilot. Other: run_jev.cmd holdout
REM Smoke: run_jev.cmd pilot --limit 1 --images 0   (extra args are passed on)
REM Reads OPENROUTER_API_KEY and OPENAI_API_KEY from .dev.vars into this window only; keys are never printed or logged.
cd /d "%~dp0..\.."
set "RUN=%~1"
if "%RUN%"=="" set "RUN=pilot"
for /f "usebackq eol=# tokens=1,* delims==" %%a in (".dev.vars") do (
  if "%%a"=="OPENROUTER_API_KEY" set "OPENROUTER_API_KEY=%%~b"
  if "%%a"=="OPENAI_API_KEY" set "OPENAI_API_KEY=%%~b"
)
if not defined OPENROUTER_API_KEY (echo OPENROUTER_API_KEY missing in .dev.vars & pause & exit /b 1)
if not defined OPENAI_API_KEY (echo OPENAI_API_KEY missing in .dev.vars & pause & exit /b 1)
set PYTHONIOENCODING=utf-8
echo === START %RUN% %date% %time% >> .cache\graph\jev_run.log
uv run --no-project --python 3.12 --with numpy python -B -I bench\graph\g_run.py %RUN% --live %2 %3 %4 %5 %6 %7 %8 %9 >> .cache\graph\jev_run.log 2>&1
echo === exit %errorlevel% %date% %time% >> .cache\graph\jev_run.log
echo Done. See .cache\graph\%RUN%\report.md
uv run --no-project --python 3.12 python -B -I bench\graph\view_pilot.py
start "" ".cache\graph\pilot\view.html"
pause
