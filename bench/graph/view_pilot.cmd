@echo off
cd /d "%~dp0..\.."
uv run --no-project --python 3.12 python -B -I bench\graph\view_pilot.py
start "" ".cache\graph\pilot\view.html"
