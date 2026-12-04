"""Read-only probe of the H&M data before designing the recommendation test set.
Usage (Windows, repo root):
  uv run --no-project --with duckdb python -I bench/reco/probe.py .cache/articles.parquet .cache/hm/*.parquet
Writes .cache/reco/probe.txt. Parquet files are untrusted data: only DuckDB reads them."""
import json, pathlib, sys, time
import duckdb

articles, tx = sys.argv[1], sys.argv[2:]
out = pathlib.Path(".cache/reco"); out.mkdir(parents=True, exist_ok=True)
lines = []
def p(*a):
    s = " ".join(str(x) for x in a); print(s); lines.append(s)

con = duckdb.connect()
if __import__('os').environ.get('DUCKDB_TMP'): con.execute("SET temp_directory = '" + __import__('os').environ['DUCKDB_TMP'].replace("'", "''") + "'")  # spill outside the repo when it is on a share
q = lambda s: con.execute(s).fetchall()
A = f"read_parquet('{articles}')"
T = "read_parquet([" + ",".join(f"'{f}'" for f in tx) + "])"
t0 = time.time()
p("## articles schema"); [p(r) for r in q(f"DESCRIBE SELECT * FROM {A}")]
p("## transactions schema"); [p(r) for r in q(f"DESCRIBE SELECT * FROM {T}")]
p("## sizes", q(f"SELECT count(*), count(DISTINCT article_id), count(DISTINCT product_code) FROM {A}"))
p("## tx", q(f"SELECT count(*), min(t_dat), max(t_dat), count(DISTINCT customer_id), count(DISTINCT article_id) FROM {T}"))
p("## tx per month"); [p(r) for r in q(f"SELECT substr(CAST(t_dat AS VARCHAR),1,7) m, count(*) FROM {T} GROUP BY 1 ORDER BY 1")]
p("## index_group x product_group"); [p(r) for r in q(f"SELECT index_group_name, product_group_name, count(*) FROM {A} GROUP BY 1,2 ORDER BY 1,3 DESC")]
p("## product_type_name (top 120)"); [p(r) for r in q(f"SELECT product_group_name, product_type_name, count(*) FROM {A} GROUP BY 1,2 ORDER BY 3 DESC LIMIT 120")]
p("## colour_group_name"); [p(r) for r in q(f"SELECT colour_group_code, colour_group_name, perceived_colour_master_name, count(*) FROM {A} GROUP BY ALL ORDER BY 4 DESC")]
p("## graphical_appearance_name"); [p(r) for r in q(f"SELECT graphical_appearance_name, count(*) FROM {A} GROUP BY 1 ORDER BY 2 DESC LIMIT 30")]
# same-day baskets with >= 2 distinct products, per quarter
con.execute(f"CREATE TABLE b AS SELECT DISTINCT customer_id c, CAST(t_dat AS VARCHAR) d, article_id // 1000 pc FROM {T}")
p("## baskets (customer, day): total / with >=2 products, per quarter")
[p(r) for r in q("""SELECT substr(d,1,4)||'Q'||CAST((CAST(substr(d,6,2) AS INT)+2)//3 AS VARCHAR) qtr, count(*), count(*) FILTER (WHERE n>=2)
  FROM (SELECT c, d, count(*) n FROM b GROUP BY 1,2) GROUP BY 1 ORDER BY 1""")]
cat = [int(x["productCode"]) for x in json.loads(pathlib.Path("seed/catalog.json").read_text(encoding="utf-8"))]
con.execute("CREATE TABLE cat(pc BIGINT)"); con.executemany("INSERT INTO cat VALUES (?)", [(c,) for c in cat])
p("## shop catalog products:", len(cat))
p("## catalog baskets with >=2 catalog products, per quarter")
[p(r) for r in q("""SELECT substr(d,1,4)||'Q'||CAST((CAST(substr(d,6,2) AS INT)+2)//3 AS VARCHAR) qtr, count(*)
  FROM (SELECT c, d FROM b WHERE pc IN (SELECT pc FROM cat) GROUP BY 1,2 HAVING count(*)>=2) GROUP BY 1 ORDER BY 1""")]
p("## catalog products first/last sale"); [p(r) for r in q("SELECT min(d), max(d), count(DISTINCT pc) FROM b WHERE pc IN (SELECT pc FROM cat)")]
p(f"## done in {time.time()-t0:.0f}s")
(out / "probe.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
