ALTER TABLE entries ADD COLUMN ref_id INT REFERENCES entries(id);
ALTER TABLE payments ADD COLUMN entry_id INT REFERENCES entries(id);
ALTER TABLE people ADD COLUMN pin_salt TEXT, ADD COLUMN pin_hash TEXT;
CREATE TABLE pin_failures (person_id INT NOT NULL, at TIMESTAMPTZ NOT NULL DEFAULT now());
