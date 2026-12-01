-- English content, tags and outfit pairs (spec §7.6). ALTER ADD COLUMN accepts CHECK when the default satisfies it.
ALTER TABLE categories ADD COLUMN name_en TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN name_en TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN description_en TEXT;
ALTER TABLE products ADD COLUMN material_en TEXT;
ALTER TABLE products ADD COLUMN fit_en TEXT;
ALTER TABLE products ADD COLUMN seasons TEXT NOT NULL DEFAULT '[]'; -- JSON array of mua-he | mua-dong | quanh-nam
ALTER TABLE products ADD COLUMN role TEXT NOT NULL DEFAULT 'top' CHECK (role IN ('top', 'bottom', 'dress', 'outer', 'other'));
ALTER TABLE products ADD COLUMN formality INTEGER NOT NULL DEFAULT 1 CHECK (formality BETWEEN 1 AND 3);
ALTER TABLE products ADD COLUMN pattern TEXT NOT NULL DEFAULT 'plain' CHECK (pattern IN ('plain', 'pattern'));
ALTER TABLE products ADD COLUMN tags TEXT NOT NULL DEFAULT '{"vi":[],"en":[]}'; -- JSON {vi: string[], en: string[]}
ALTER TABLE variants ADD COLUMN color_en TEXT NOT NULL DEFAULT '';

-- Only pairs that pass the static filters are stored, one row per direction. cobuy_lift is filled by the co-purchase task.
CREATE TABLE outfit_pairs (
  product_id INTEGER NOT NULL REFERENCES products(id),
  partner_id INTEGER NOT NULL REFERENCES products(id),
  rule_score REAL NOT NULL CHECK (rule_score BETWEEN 0 AND 1),
  cobuy_lift REAL,
  PRIMARY KEY (product_id, partner_id)
);
