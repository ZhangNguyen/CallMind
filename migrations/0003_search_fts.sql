-- BM25 search (spec §7.11). rowid = products.id; both columns hold accent-stripped text, filled by the seed and by admin edits.
CREATE VIRTUAL TABLE products_fts USING fts5(title, body);
