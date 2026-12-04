@echo off
REM Double-click to run the recommendation pipeline (bench\reco\run_all.ps1); log in .cache\reco\run.log
cd /d "%~dp0..\.."
powershell -NoProfile -ExecutionPolicy Bypass -File bench\reco\run_all.ps1 %*
echo.
echo Finished. See .cache\reco\run.log
pause
