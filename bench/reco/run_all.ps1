# Runs the whole recommendation evaluation pipeline in order and logs to .cache/reco/run.log.
# Usage (repo root):  powershell -ExecutionPolicy Bypass -File bench\reco\run_all.ps1 [-From <step>]
param([int]$From = 1)
$ErrorActionPreference = "Continue"  # native stderr (uv progress) must not abort in Windows PowerShell 5.1
$env:PYTHONIOENCODING = "utf-8"
Set-Location (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))
New-Item -ItemType Directory -Force .cache\reco | Out-Null
$log = ".cache\reco\run.log"
$tx = (Get-ChildItem .cache\hm\*.parquet | ForEach-Object FullName)
$steps = @(
  @{ n = 1;  name = "selftest";        args = @("--with","numpy","python","-B","-I","bench/reco/selftest.py") },
  @{ n = 2;  name = "selftest_ranker"; args = @("--with","numpy","python","-B","-I","bench/reco/selftest_ranker.py") },
  @{ n = 3;  name = "probe";           args = @("--with","duckdb","python","-B","-I","bench/reco/probe.py",".cache/articles.parquet") + $tx },
  @{ n = 4;  name = "build_eval";      args = @("--with","duckdb","--with","numpy","python","-B","-I","bench/reco/build_eval.py",".cache/articles.parquet") + $tx + @("--memory-limit","12GB") },
  @{ n = 5;  name = "run_baselines";   args = @("--with","numpy","python","-B","-I","bench/reco/run_baselines.py") },
  @{ n = 6;  name = "embeddings";      args = @("--with","duckdb","--with","numpy","--with","gensim","--with","scipy","python","-B","-I","bench/reco/embeddings.py",".cache/articles.parquet") + $tx + @("--memory-limit","12GB") },
  @{ n = 7;  name = "candidates";      args = @("--with","numpy","python","-B","-I","bench/reco/candidates.py") },
  @{ n = 8;  name = "train_ranker";    args = @("--with","numpy","--with","lightgbm","python","-B","-I","bench/reco/train_ranker.py") },
  @{ n = 9;  name = "run_models";      args = @("--with","numpy","--with","lightgbm","python","-B","-I","bench/reco/run_models.py") },
  @{ n = 10; name = "run_models_human";args = @("--with","numpy","--with","lightgbm","python","-B","-I","bench/reco/run_models.py","--human") },
  @{ n = 11; name = "report";          args = @("--with","numpy","python","-B","-I","bench/reco/report.py","--subsets","--health") }
)
foreach ($s in $steps) {
  if ($s.n -lt $From) { continue }
  $t0 = Get-Date
  "=== STEP $($s.n) $($s.name) START $t0" | Tee-Object -FilePath $log -Append
  & uv run --no-project @($s.args) 2>&1 | Tee-Object -FilePath $log -Append
  $code = $LASTEXITCODE
  "=== STEP $($s.n) $($s.name) EXIT $code in $([int]((Get-Date) - $t0).TotalSeconds)s" | Tee-Object -FilePath $log -Append
  if ($code -ne 0) { "=== STOPPED at step $($s.n). Fix, then rerun with -From $($s.n)" | Tee-Object -FilePath $log -Append; exit $code }
}
"=== ALL DONE $(Get-Date)" | Tee-Object -FilePath $log -Append
