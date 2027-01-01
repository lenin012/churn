-- revision 1
CREATE TABLE orders (order_id TEXT PRIMARY KEY, repo TEXT NOT NULL, state TEXT NOT NULL);
CREATE TABLE home_patches (order_id TEXT PRIMARY KEY, base_commit TEXT NOT NULL, FOREIGN KEY (order_id) REFERENCES orders);

-- revision 1 to 2
ALTER TABLE home_patches ADD COLUMN patch_path TEXT;
