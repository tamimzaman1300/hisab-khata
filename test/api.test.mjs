import assert from "node:assert/strict";
import { NetlifyDB } from "@netlify/database-dev";
import pg from "pg";
import { createHandler } from "../lib/app.mjs";

const db = new NetlifyDB();
const url = await db.start();
await db.applyMigrations("./netlify/database/migrations");
const pool = new pg.Pool({ connectionString: url, max: 1 });
const handler = createHandler(pool);
async function call(path, { body, token, key } = {}) {
  const headers = {};
  if (token) headers.authorization = "Bearer " + token;
  if (key) headers["x-key"] = key;
  const r = await handler(new Request("http://x/api/" + path, body ? { method: "POST", headers, body: JSON.stringify(body) } : { headers }), { ip: "1" });
  return { s: r.status, ...(await r.json()) };
}
const password = "test-only-password";
const { token } = await call("setup", { body: { password } });
assert.ok(token);
assert.equal((await call("setup", { body: { password } })).s, 409);
assert.equal((await call("people")).s, 401);
assert.equal((await call("people", { token: token + "0" })).s, 401);
const a = (await call("people", { token, body: { name: "A" } })).id;
const b = (await call("people", { token, body: { name: "B" } })).id;
await call("entry", { token, body: { personId: a, type: "lent", amount: "১০০০", date: "2026-12-28" } });
assert.equal((await call("entry", { token, body: { personId: a, type: "lent", amount: "-5", date: "2026-12-28" } })).s, 400);
assert.equal((await call("entry", { token, body: { personId: a, type: "lent", amount: "5", date: "2026-02-31" } })).s, 400);
const { key } = await call("link", { token, body: { personId: a } });
assert.equal((await call("people", { key })).s, 401);           // person cannot use owner routes
let mine = await call("my/pay", { key, body: { amount: "400", method: "bkash", clientId: "c1" } });
assert.equal(mine.balance, 100000);                             // pending does not deduct
mine = await call("my/pay", { key, body: { amount: "400", method: "bkash", clientId: "c1" } });
assert.equal(mine.payments.length, 1);                          // double tap ignored
assert.equal((await call("my/pay", { key, body: { amount: "601", clientId: "c2" } })).s, 400);
const pid = mine.payments[0].id;
assert.equal((await call("decide", { key, body: { id: pid, approve: true } })).s, 401);
assert.equal((await call("decide", { token, body: { id: pid, approve: true } })).s, 200);
assert.equal((await call("decide", { token, body: { id: pid, approve: true } })).s, 409);
assert.equal((await call("my/ledger", { key })).balance, 60000);
const other = await call("link", { token, body: { personId: b } });
assert.equal((await call("my/ledger", { key: other.key })).entries.length, 0);
await call("link", { token, body: { personId: a, revoke: true } });
assert.equal((await call("my/ledger", { key })).s, 401);
// offline queue: replays must not duplicate, and a new person can be referenced before it has an id
for (let i = 0; i < 2; i++) await call("people", { token, body: { name: "C", clientId: "pc" } });
for (let i = 0; i < 2; i++) await call("entry", { token, body: { personClientId: "pc", type: "lent", amount: "50", date: "2026-12-28", clientId: "ec" } });
const all = await call("sync", { token });
assert.equal(all.people.filter((p) => p.client_id === "pc").length, 1);
assert.equal(all.entries.filter((e) => e.client_id === "ec").length, 1);
assert.equal((await call("sync", {})).s, 401);
// a payment against a particular item, and a PIN on the link
const c = (await call("people", { token, body: { name: "D" } })).id;
const loan = (await call("entry", { token, body: { personId: c, type: "lent", amount: "300", note: "rent", date: "2026-12-28" } })).entries[0].id;
await call("entry", { token, body: { personId: c, type: "lent", amount: "500", note: "food", date: "2026-12-28" } });
assert.equal((await call("entry", { token, body: { personId: b, type: "got_back", amount: "1", refId: loan, date: "2026-12-28" } })).s, 400);
const k = (await call("link", { token, body: { personId: c } })).key;
assert.equal((await call("my/pay", { key: k, body: { amount: "301", entryId: loan, clientId: "i1" } })).s, 400);
const paid = await call("my/pay", { key: k, body: { amount: "300", entryId: loan, clientId: "i2" } });
assert.equal((await call("my/pay", { key: k, body: { amount: "1", entryId: loan, clientId: "i3" } })).s, 400);
await call("decide", { token, body: { id: paid.payments[0].id, approve: true } });
assert.ok((await call("my/ledger", { key: k })).entries.some((e) => e.ref_id === loan && e.amount === 30000));
assert.equal((await call("person", { key: k, body: { personId: c, name: "x", pin: "1111" } })).s, 401);
assert.equal((await call("person", { token, body: { personId: c, name: "D2", pin: "4321" } })).s, 200);
assert.equal((await call("my/ledger", { key: k })).s, 403);
const withPin = async (pin) => (await handler(new Request("http://x/api/my/ledger", { headers: { "x-key": k, "x-pin": pin } }), { ip: "1" })).status;
assert.equal(await withPin("4321"), 200);
for (let i = 0; i < 8; i++) assert.equal(await withPin("0000"), 403);
assert.equal(await withPin("4321"), 429);
for (let i = 0; i < 8; i++) await call("login", { body: { password: "wrong-password" } });
assert.equal((await call("login", { body: { password } })).s, 429);
console.log("ALL TESTS PASSED");
await pool.end(); await db.stop(); process.exit(0);
