CREATE TABLE app_config (
  id INT PRIMARY KEY CHECK (id = 1),
  salt TEXT NOT NULL,
  pass_hash TEXT NOT NULL,
  secret TEXT NOT NULL
);
CREATE TABLE people (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  access_key TEXT UNIQUE,
  client_id TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE payments (
  id SERIAL PRIMARY KEY,
  person_id INT NOT NULL REFERENCES people(id),
  amount BIGINT NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL DEFAULT '',
  reference TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  client_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at TIMESTAMPTZ,
  UNIQUE (person_id, client_id)
);
CREATE TABLE entries (
  id SERIAL PRIMARY KEY,
  person_id INT NOT NULL REFERENCES people(id),
  type TEXT NOT NULL CHECK (type IN ('lent','borrowed','got_back','paid_back')),
  amount BIGINT NOT NULL CHECK (amount > 0),
  note TEXT NOT NULL DEFAULT '',
  entry_date DATE NOT NULL,
  voided BOOLEAN NOT NULL DEFAULT false,
  payment_id INT UNIQUE REFERENCES payments(id),
  client_id TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE login_failures (ip TEXT NOT NULL, at TIMESTAMPTZ NOT NULL DEFAULT now());
