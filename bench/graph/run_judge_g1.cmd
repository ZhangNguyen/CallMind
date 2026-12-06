@echo off
REM Double-click: blind GPT judge for the graph recommender G holdout (run 1, then run 2). Log: .cache\graph\judge_g1\run.log
cd /d "%~dp0..\.."
echo === START %date% %time% >> .cache\graph\judge_g1\run.log
node bench\reco\judge_gpt.mjs --mode combo --run 1 --concurrency 1 --dir .cache\graph\judge_g1 >> .cache\graph\judge_g1\run.log 2>&1
echo === run 1 exit %errorlevel% >> .cache\graph\judge_g1\run.log
node bench\reco\judge_gpt.mjs --mode combo --run 2 --concurrency 1 --dir .cache\graph\judge_g1 >> .cache\graph\judge_g1\run.log 2>&1
echo === run 2 exit %errorlevel% >> .cache\graph\judge_g1\run.log
echo === DONE %date% %time% >> .cache\graph\judge_g1\run.log
timeout /t 3
