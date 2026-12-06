-- Graph outfit recommender (phase P5): English H&M catalog (6,200 products, USD cents) plus the data the Worker needs at request time.
-- Filled by seed/build.ts from seed/graph_catalog.json (made by bench/graph/export_seed.py).
ALTER TABLE products ADD COLUMN ptype TEXT; -- H&M product type, e.g. 'Blazer'
ALTER TABLE products ADD COLUMN section TEXT; -- H&M section, e.g. 'Womens Everyday Basics'
ALTER TABLE products ADD COLUMN vec TEXT; -- JSON: 32 floats, node2vec embedding (cosine = dot product)

-- 6,200 products x 13,871 images: the catalog queries look images up by product.
CREATE INDEX idx_product_images_product ON product_images(product_id);

-- Co-purchase network, one row per direction, so a product's neighbours are one lookup on a. w = ln((n_ab+1)/(E_ab+1)); is_set = same-line set.
CREATE TABLE graph_edges (
  a INTEGER,
  b INTEGER,
  w REAL NOT NULL,
  n_ab INTEGER NOT NULL,
  is_set INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (a, b)
) WITHOUT ROWID;

-- No-context candidates per base, computed offline: JSON {slot: [[code, cos, src]]}, slot = the slot's roles joined by '+' (e.g. 'bottom', 'top+dress'), src = neighbour | near | fallback.
CREATE TABLE graph_pool (
  base_id INTEGER PRIMARY KEY,
  pool TEXT NOT NULL
);

-- Finished outfits per request context (key = context_key).
CREATE TABLE outfit_cache (
  key TEXT PRIMARY KEY,
  base_id INTEGER NOT NULL,
  context TEXT NOT NULL,
  outfits TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Colour pairs by co-purchase (n_ab >= 20); lift is raw, shrinking happens in code. Colours are H&M colour names.
CREATE TABLE color_pairs (
  gender TEXT,
  base_role TEXT,
  cand_role TEXT,
  base_color TEXT,
  cand_color TEXT,
  n_ab INTEGER NOT NULL,
  lift REAL NOT NULL,
  PRIMARY KEY (gender, base_role, cand_role, base_color, cand_color)
) WITHOUT ROWID;

-- Baskets per catalog colour, for the most-sold fallback.
CREATE TABLE color_sales (
  product_id INTEGER,
  color TEXT,
  n INTEGER NOT NULL,
  PRIMARY KEY (product_id, color)
) WITHOUT ROWID;
