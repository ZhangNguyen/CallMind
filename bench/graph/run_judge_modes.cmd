@echo off
cd /d "%~dp0..\.."
set PYTHONIOENCODING=utf-8
set PY=uv run --no-project --python 3.12 --with numpy python -B -I
if not exist ".cache\graph" mkdir ".cache\graph"
%PY% bench\graph\judge_modes.py --order 1 >> .cache\graph\judge_run.log 2>&1
%PY% bench\graph\judge_modes.py --order 2 >> .cache\graph\judge_run.log 2>&1
%PY% bench\graph\judge_modes.py --summary >> .cache\graph\judge_run.log 2>&1
start "" ".cache\graph\pilot\judge\summary.md"
pause
