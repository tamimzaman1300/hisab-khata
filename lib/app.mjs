import { randomBytes, scryptSync, createHmac, timingSafeEqual } from "node:crypto";

class Fail extends Error { constructor(status, message) { super(message); this.status = status; } }
const json = (data, status = 200) =>
  Response.json(data, { status, headers: { "cache-control": "no-store" } });
const hashPass = (p, salt) => scryptSync(p, salt, 32).toString("hex");
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const sign = (secret, v) => createHmac("sha256", secret).update(v).digest("hex");
const makeToken = (secret) => { const exp = String(Date.now() + 30 * 864e5); return exp + "." + sign(secret, exp); };
const text = (v, max = 120) => String(v ?? "").trim().slice(0, max);
const id = (v) => { const n = Number(v); if (!Number.isInteger(n) || n < 1 || n > 2147483647) throw new Fail(400, "ভুল অনুরোধ"); return n; };

// taka (Bangla or English digits) -> integer paisa
export function toPaisa(v) {
  const s = String(v ?? "").replace(/[০-৯]/g, (d) => "০১২৩৪৫৬৭৮৯".indexOf(d)).replace(/,/g, "").trim();
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(s)) throw new Fail(400, "টাকার পরিমাণ ঠিকভাবে লিখুন");
  const [t, p = ""] = s.split(".");
  const n = Number(t) * 100 + Number(p.padEnd(2, "0"));
  if (n <= 0) throw new Fail(400, "পরিমাণ শূন্যের বেশি হতে হবে");
  return n;
}

const BAL = `COALESCE(SUM(CASE WHEN e.voided THEN 0 WHEN e.type IN ('lent','paid_back') THEN e.amount ELSE -e.amount END),0)`;

async function tx(pool, fn) {
  const c = await pool.connect();
  try { await c.query("BEGIN"); const r = await fn(c); await c.query("COMMIT"); return r; }
  catch (e) { await c.query("ROLLBACK"); throw e; }
  finally { c.release(); }
}

const digits = (v) => String(v ?? "").replace(/[০-৯]/g, (d) => "০১২৩৪৫৬৭৮৯".indexOf(d)).trim();

// an item (a particular loan) that a repayment is made against, with what is still unpaid on it
async function item(c, personId, entryId, type) {
  const r = (await c.query(
    "SELECT i.id,i.note,i.amount-COALESCE((SELECT SUM(amount) FROM entries WHERE ref_id=i.id AND NOT voided),0) due FROM entries i WHERE i.id=$1 AND i.person_id=$2 AND i.type=$3 AND NOT i.voided",
    [id(entryId), personId, type])).rows[0];
  if (!r) throw new Fail(400, "এই বাবদটি পাওয়া যায়নি");
  return { ...r, due: Number(r.due) };
}

async function ledger(q, personId) {
  const person = (await q.query("SELECT id,name,phone,pin_hash IS NOT NULL has_pin FROM people WHERE id=$1", [personId])).rows[0];
  if (!person) throw new Fail(404, "পাওয়া যায়নি");
  const balance = Number((await q.query(`SELECT ${BAL} b FROM entries e WHERE person_id=$1`, [personId])).rows[0].b);
  const entries = (await q.query(
    "SELECT id,type,amount,note,to_char(entry_date,'YYYY-MM-DD') date,voided,client_id,ref_id FROM entries WHERE person_id=$1 ORDER BY entry_date DESC,id DESC", [personId])).rows;
  const payments = (await q.query(
    "SELECT id,amount,method,reference,status,client_id,entry_id,created_at FROM payments WHERE person_id=$1 ORDER BY id DESC", [personId])).rows;
  for (const x of [...entries, ...payments]) x.amount = Number(x.amount);
  return { person, balance, entries, payments };
}

export function createHandler(pool) {
  const q = (s, p) => pool.query(s, p);
  const config = async () => (await q("SELECT * FROM app_config WHERE id=1")).rows[0];

  async function route(req, ip) {
    const path = new URL(req.url).pathname.replace(/^\/api\//, "");
    const post = req.method === "POST";
    let body = {};
    if (post) {
      const raw = await req.text();
      if (raw.length > 5000) throw new Fail(413, "অনেক বড় অনুরোধ");
      try { body = JSON.parse(raw || "{}") ?? {}; } catch { throw new Fail(400, "ভুল অনুরোধ"); }
    }
    const cfg = await config();

    if (path === "status") return json({ setup: !!cfg });
    if (path === "setup" && post) {
      const pass = String(body.password ?? "");
      if (pass.length < 8 || pass.length > 200) throw new Fail(400, "পাসওয়ার্ড অন্তত ৮ অক্ষরের দিন");
      const salt = randomBytes(16).toString("hex"), secret = randomBytes(32).toString("hex");
      const r = await q("INSERT INTO app_config(id,salt,pass_hash,secret) VALUES(1,$1,$2,$3) ON CONFLICT DO NOTHING RETURNING id",
        [salt, hashPass(pass, salt), secret]);
      if (!r.rows.length) throw new Fail(409, "আগেই সেটআপ হয়েছে, লগইন করুন");
      return json({ token: makeToken(secret) });
    }
    if (!cfg) throw new Fail(409, "আগে সেটআপ করুন");

    if (path === "login" && post) {
      const n = (await q("SELECT count(*) n FROM login_failures WHERE ip=$1 AND at > now() - interval '15 minutes'", [ip])).rows[0].n;
      if (Number(n) >= 8) throw new Fail(429, "বারবার ভুল হয়েছে, ১৫ মিনিট পর চেষ্টা করুন");
      if (!same(hashPass(String(body.password ?? "").slice(0, 200), cfg.salt), cfg.pass_hash)) {
        await q("INSERT INTO login_failures(ip) VALUES($1)", [ip]);
        throw new Fail(401, "পাসওয়ার্ড ভুল");
      }
      return json({ token: makeToken(cfg.secret) });
    }

    // ---- the other person: access only to their own ledger ----
    if (path.startsWith("my/")) {
      const key = req.headers.get("x-key") || "";
      const p = key && (await q("SELECT id,pin_salt,pin_hash FROM people WHERE access_key=$1", [key])).rows[0];
      if (!p) throw new Fail(401, "এই লিংকটি আর কাজ করছে না");
      if (p.pin_hash) {
        const pin = digits(req.headers.get("x-pin")).slice(0, 8);
        const n = (await q("SELECT count(*) n FROM pin_failures WHERE person_id=$1 AND at > now() - interval '15 minutes'", [p.id])).rows[0].n;
        if (Number(n) >= 8) throw new Fail(429, "বারবার ভুল পিন, ১৫ মিনিট পর চেষ্টা করুন");
        if (!pin) throw new Fail(403, "পিন দিন");
        if (!same(hashPass(pin, p.pin_salt), p.pin_hash)) {
          await q("INSERT INTO pin_failures(person_id) VALUES($1)", [p.id]);
          throw new Fail(403, "পিন ভুল");
        }
      }
      if (path === "my/ledger") return json(await ledger(pool, p.id));
      if (path === "my/pay" && post) {
        const amount = toPaisa(body.amount);
        const clientId = text(body.clientId, 64);
        if (!clientId) throw new Fail(400, "ভুল অনুরোধ");
        await tx(pool, async (c) => {
          await c.query("SELECT id FROM people WHERE id=$1 FOR UPDATE", [p.id]);
          const dup = await c.query("SELECT 1 FROM payments WHERE person_id=$1 AND client_id=$2", [p.id, clientId]);
          if (dup.rows.length) return;
          const bal = Number((await c.query(`SELECT ${BAL} b FROM entries e WHERE person_id=$1`, [p.id])).rows[0].b);
          const pend = Number((await c.query("SELECT COALESCE(SUM(amount),0) s FROM payments WHERE person_id=$1 AND status='pending'", [p.id])).rows[0].s);
          if (amount > bal - pend) throw new Fail(400, "বাকি টাকার চেয়ে বেশি দেওয়া যাবে না (অপেক্ষমাণ পেমেন্টসহ)");
          let entryId = null;
          if (body.entryId) {
            const it = await item(c, p.id, body.entryId, "lent");
            const wait = Number((await c.query("SELECT COALESCE(SUM(amount),0) s FROM payments WHERE entry_id=$1 AND status='pending'", [it.id])).rows[0].s);
            if (amount > it.due - wait) throw new Fail(400, "এই বাবদে বাকি টাকার চেয়ে বেশি দেওয়া যাবে না");
            entryId = it.id;
          }
          await c.query("INSERT INTO payments(person_id,amount,method,reference,client_id,entry_id) VALUES($1,$2,$3,$4,$5,$6)",
            [p.id, amount, text(body.method, 30), text(body.reference, 80), clientId, entryId]);
        });
        return json(await ledger(pool, p.id));
      }
      throw new Fail(404, "পাওয়া যায়নি");
    }

    // ---- owner only below ----
    const [exp, mac] = (req.headers.get("authorization") || "").replace("Bearer ", "").split(".");
    if (!exp || !mac || !(Number(exp) > Date.now()) || !same(mac, sign(cfg.secret, exp))) throw new Fail(401, "আবার লগইন করুন");

    if (path === "sync" && !post) { // everything the owner needs to work offline
      const people = (await q("SELECT id,name,phone,client_id,pin_hash IS NOT NULL has_pin FROM people ORDER BY name")).rows;
      const entries = (await q("SELECT id,person_id,type,amount,note,to_char(entry_date,'YYYY-MM-DD') date,voided,client_id,ref_id FROM entries ORDER BY entry_date DESC,id DESC")).rows;
      const pending = (await q("SELECT y.id,y.person_id,p.name,y.amount,y.method,y.reference,i.note item FROM payments y JOIN people p ON p.id=y.person_id LEFT JOIN entries i ON i.id=y.entry_id WHERE y.status='pending' ORDER BY y.id")).rows;
      for (const x of [...entries, ...pending]) x.amount = Number(x.amount);
      return json({ people, entries, pending });
    }
    if (path === "people" && !post) {
      const people = (await q(`SELECT p.id,p.name,p.phone,${BAL} balance FROM people p LEFT JOIN entries e ON e.person_id=p.id GROUP BY p.id ORDER BY p.name`)).rows;
      const pending = (await q("SELECT y.id,y.person_id,p.name,y.amount,y.method,y.reference FROM payments y JOIN people p ON p.id=y.person_id WHERE y.status='pending' ORDER BY y.id")).rows;
      for (const x of people) x.balance = Number(x.balance);
      for (const x of pending) x.amount = Number(x.amount);
      return json({ people, pending });
    }
    if (path === "people" && post) {
      const name = text(body.name, 60);
      if (!name) throw new Fail(400, "নাম লিখুন");
      const cid = text(body.clientId, 64) || null;
      const r = await q("INSERT INTO people(name,phone,client_id) VALUES($1,$2,$3) ON CONFLICT (client_id) DO UPDATE SET client_id=EXCLUDED.client_id RETURNING id",
        [name, text(body.phone, 20), cid]);
      return json({ id: r.rows[0].id });
    }
    if (path === "ledger") return json(await ledger(pool, id(new URL(req.url).searchParams.get("id"))));
    if (path === "entry" && post) {
      // a person added offline is referred to by its client id until it has a server id
      let ref = body.personId;
      if (!ref && body.personClientId)
        ref = (await q("SELECT id FROM people WHERE client_id=$1", [text(body.personClientId, 64)])).rows[0]?.id;
      const person = id(ref), amount = toPaisa(body.amount);
      if (!["lent", "borrowed", "got_back", "paid_back"].includes(body.type)) throw new Fail(400, "ধরন বেছে নিন");
      const date = String(body.date ?? "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)
        throw new Fail(400, "তারিখ দিন");
      await ledger(pool, person);
      let refId = null;
      if (body.refId && (body.type === "got_back" || body.type === "paid_back"))
        refId = (await item(pool, person, body.refId, body.type === "got_back" ? "lent" : "borrowed")).id;
      await q("INSERT INTO entries(person_id,type,amount,note,entry_date,client_id,ref_id) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (client_id) DO NOTHING",
        [person, body.type, amount, text(body.note), date, text(body.clientId, 64) || null, refId]);
      return json(await ledger(pool, person));
    }
    if (path === "void" && post) {
      const r = await q("UPDATE entries SET voided=true WHERE id=$1 RETURNING person_id", [id(body.id)]);
      if (!r.rows.length) throw new Fail(404, "পাওয়া যায়নি");
      return json(await ledger(pool, r.rows[0].person_id));
    }
    if (path === "decide" && post) {
      const payId = id(body.id), approve = body.approve === true;
      await tx(pool, async (c) => {
        const r = await c.query("UPDATE payments SET status=$2, decided_at=now() WHERE id=$1 AND status='pending' RETURNING *",
          [payId, approve ? "approved" : "rejected"]);
        const y = r.rows[0];
        if (!y) throw new Fail(409, "এটার সিদ্ধান্ত আগেই হয়েছে");
        if (approve) await c.query(
          "INSERT INTO entries(person_id,type,amount,note,entry_date,payment_id,ref_id) VALUES($1,'got_back',$2,$3,(now() AT TIME ZONE 'Asia/Dhaka')::date,$4,$5)",
          [y.person_id, y.amount, text([y.method, y.reference].filter(Boolean).join(" · ")), y.id, y.entry_id]);
      });
      return json({ ok: true });
    }
    if (path === "person" && post) { // rename, and set or remove the link PIN
      const person = id(body.personId), name = text(body.name, 60), pin = digits(body.pin);
      if (!name) throw new Fail(400, "নাম লিখুন");
      if (pin && !/^\d{4,8}$/.test(pin)) throw new Fail(400, "পিন ৪ থেকে ৮ সংখ্যার দিন");
      const r = await q("UPDATE people SET name=$2, phone=$3 WHERE id=$1 RETURNING id", [person, name, text(body.phone, 20)]);
      if (!r.rows.length) throw new Fail(404, "পাওয়া যায়নি");
      if (pin || body.removePin) {
        const salt = pin ? randomBytes(16).toString("hex") : null;
        await q("UPDATE people SET pin_salt=$2, pin_hash=$3 WHERE id=$1", [person, salt, pin ? hashPass(pin, salt) : null]);
        await q("DELETE FROM pin_failures WHERE person_id=$1", [person]);
      }
      return json({ ok: true });
    }
    if (path === "link" && post) { // create, replace or revoke a person's private link
      const key = body.revoke ? null : randomBytes(24).toString("base64url");
      const person = id(body.personId);
      if (!body.revoke && !body.renew) {
        const cur = (await q("SELECT access_key FROM people WHERE id=$1", [person])).rows[0];
        if (cur?.access_key) return json({ key: cur.access_key });
      }
      const r = await q("UPDATE people SET access_key=$2 WHERE id=$1 RETURNING id", [person, key]);
      if (!r.rows.length) throw new Fail(404, "পাওয়া যায়নি");
      return json({ key });
    }
    throw new Fail(404, "পাওয়া যায়নি");
  }

  return async (req, context) => {
    try { return await route(req, context?.ip || "local"); }
    catch (e) {
      if (e instanceof Fail) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: "সার্ভারে সমস্যা হয়েছে" }, 500);
    }
  };
}
