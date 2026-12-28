"use strict";
const app = document.getElementById("app");
let dirty = false; // the user has started filling a form
app.addEventListener("input", () => (dirty = true));
const show = (...nodes) => { dirty = false; app.replaceChildren(...nodes.filter(Boolean)); };
const hashKey = location.hash.startsWith("#k=") ? location.hash.slice(3) : null;
if (hashKey) localStorage.setItem("personKey", hashKey);
// an installed home-screen icon may open without the #k= part
const key = hashKey || (localStorage.getItem("token") ? null : localStorage.getItem("personKey"));
const TYPES = { lent: "আমি ধার দিলাম", borrowed: "আমি ধার নিলাম", got_back: "টাকা ফেরত পেলাম", paid_back: "আমি ফেরত দিলাম" };
const THEIR = { lent: "আপনি ধার নিলেন", borrowed: "আপনি ধার দিলেন", got_back: "আপনি ফেরত দিলেন", paid_back: "আপনি ফেরত পেলেন" };
const STATUS = { pending: "অনুমোদনের অপেক্ষায়", approved: "অনুমোদিত", rejected: "বাতিল করা হয়েছে" };
const taka = (p) => "৳" + (Math.abs(p) / 100).toLocaleString("bn-BD", { maximumFractionDigits: 2 });

// All values go in as text nodes, never as HTML.
function h(tag, props, ...kids) {
  const el = Object.assign(document.createElement(tag), props || {});
  el.append(...kids.flat().filter((k) => k != null && k !== false));
  return el;
}
let timer;
function toast(t) {
  const m = document.getElementById("msg");
  m.textContent = t; m.style.display = "block";
  clearTimeout(timer); timer = setTimeout(() => (m.style.display = "none"), 3500);
}
async function api(path, body) {
  const headers = key ? { "x-key": key, "x-pin": localStorage.getItem(PIN) || "" } : { authorization: "Bearer " + (localStorage.getItem("token") || "") };
  let r;
  try {
    r = await fetch("/api/" + path, { method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  } catch { throw Object.assign(new Error("ইন্টারনেট নেই। এই কাজের জন্য অনলাইনে আসতে হবে"), { status: 0 }); }
  const d = await r.json().catch(() => null);
  if (!r.ok || !d) {
    if (r.status === 401 && !key && path !== "login") localStorage.removeItem("token");
    if (key && (r.status === 401 || r.status === 403)) localStorage.removeItem(CACHE); // revoked link or new PIN: drop the saved copy
    if (key && r.status === 403) localStorage.removeItem(PIN);
    throw Object.assign(new Error(d?.error || "সার্ভারে পৌঁছানো যাচ্ছে না"), { status: r.ok ? 0 : r.status });
  }
  return d;
}
const act = (fn) => async (ev) => {
  ev.preventDefault();
  const b = ev.submitter || ev.currentTarget;
  b.disabled = true;
  try { await fn(ev); } catch (e) { toast(e.message); } finally { b.disabled = false; }
};
const field = (label, props, tag = "input") => {
  const el = h(tag, props);
  return [el, h("label", {}, label, el)];
};
const form = (onSubmit, button, ...rows) =>
  h("form", { className: "card", onsubmit: act(onSubmit) }, ...rows, h("button", { className: "btn" }, button));
const btn = (label, fn, ghost) => h("button", { type: "button", className: "btn" + (ghost ? " ghost" : ""), onclick: act(fn) }, label);

// ---- offline store: last server copy + things waiting to be sent ----
const SCOPE = key ? "p:" + key.slice(0, 12) : "owner";
const CACHE = "cache:" + SCOPE, OUTBOX = "outbox:" + SCOPE, PIN = "pin:" + SCOPE;
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));
const outbox = () => load(OUTBOX, []);
let view = { page: "home" }, syncing = null, online = navigator.onLine;

function queue(path, body) {
  const clientId = crypto.randomUUID();
  try { save(OUTBOX, [...outbox(), { clientId, path, body: { ...body, clientId } }]); }
  catch { throw new Error("ফোনে জায়গা নেই, সেভ হয়নি"); }
  return clientId;
}
const drop = (clientId) => save(OUTBOX, outbox().filter((x) => x.clientId !== clientId));

function sync() {
  return (syncing ||= (async () => {
    try {
      for (const item of outbox()) { // oldest first, so a new person goes before their entries
        if (item.sent || item.error) continue;
        try { await api(item.path, item.body); item.sent = true; }
        catch (e) {
          if (!e.status || e.status >= 500 || [401, 403, 429].includes(e.status)) throw e; // retry later
          item.error = e.message; // the server refused it: show it, never drop it silently
        }
        save(OUTBOX, outbox().map((x) => (x.clientId === item.clientId ? item : x)));
      }
      const d = await api(key ? "my/ledger" : "sync");
      save(CACHE, d);
      const have = new Set([...(d.people || []), ...(d.entries || []), ...(d.payments || [])].map((x) => x.client_id));
      save(OUTBOX, outbox().filter((x) => !have.has(x.clientId)));
      online = true;
    } catch (e) {
      online = e.status > 0;
      if (e.status === 401) view.expired = true;
      if (key && (e.status === 403 || e.status === 429)) view.pinError = e.message;
    } finally { syncing = null; }
  })());
}

async function refresh() {
  if (!key && !localStorage.getItem("token")) return;
  const stored = () => localStorage.getItem(CACHE) + localStorage.getItem(OUTBOX);
  const before = stored();
  await sync();
  if (view.expired) { view = { page: "home" }; return start(); }
  if (view.pinError) return dirty ? undefined : pinView();
  // redraw only for new data, and never over a half-filled form
  if (stored() !== before && !dirty) render(); else paintStatus();
}

function statusText() {
  const n = outbox().filter((x) => !x.sent && !x.error).length;
  const wait = n ? ` · ${n.toLocaleString("bn-BD")}টি সার্ভারে যাওয়ার অপেক্ষায়` : "";
  return (online ? "● অনলাইন" : "○ অফলাইন") + wait;
}
function paintStatus() { const el = document.getElementById("net"); if (el) el.textContent = statusText(); }
const statusBar = () => h("div", { id: "net", className: "muted" }, statusText());
const failed = () => outbox().filter((x) => x.error).map((x) => h("div", { className: "card minus" },
  `সার্ভার নেয়নি (${x.body.name || x.body.amount}): ${x.error}`,
  h("div", {}, btn("মুছে ফেলুন", async () => { drop(x.clientId); render(); }, true))));

// server copy plus the owner's unsent people and entries
function ownerData() {
  const d = load(CACHE, { people: [], entries: [], pending: [] });
  const people = d.people.map((p) => ({ ...p, ref: "s" + p.id }));
  const entries = [...d.entries];
  const seen = new Set([...d.people, ...d.entries].map((x) => x.client_id));
  const waiting = outbox().filter((x) => !x.error && !seen.has(x.clientId));
  for (const x of waiting) if (x.path === "people")
    people.push({ name: x.body.name, client_id: x.clientId, ref: "c" + x.clientId, local: true });
  for (const x of waiting) if (x.path === "entry") {
    const p = people.find((p) => (x.body.personId ? p.id === x.body.personId : p.client_id === x.body.personClientId));
    if (p) entries.unshift({ person_id: p.id, ref: p.ref, ref_id: x.body.refId, type: x.body.type, amount: paisa(x.body.amount), note: x.body.note, date: x.body.date, local: true });
  }
  for (const p of people) {
    p.entries = entries.filter((e) => (e.ref ? e.ref === p.ref : p.id && e.person_id === p.id)).sort((a, b) => b.date.localeCompare(a.date));
    p.balance = p.entries.reduce((s, e) => s + (e.voided ? 0 : e.type === "lent" || e.type === "paid_back" ? e.amount : -e.amount), 0);
  }
  return { people, pending: d.pending };
}

// same rules as the server, so bad input is caught while offline too
function paisa(v) {
  const s = String(v).replace(/[০-৯]/g, (c) => "০১২৩৪৫৬৭৮৯".indexOf(c)).replace(/,/g, "").trim();
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(s) || !(Number(s) > 0)) throw new Error("টাকার পরিমাণ ঠিকভাবে লিখুন");
  return Math.round(Number(s) * 100);
}

const go = async (next) => { view = next; render(); refresh(); };
function render() {
  if (key) return theirView();
  return view.page === "person" ? personView(view.ref) : homeView();
}

async function start() {
  if (key || localStorage.getItem("token")) { render(); return refresh(); }
  let setup;
  try { ({ setup } = await api("status")); }
  catch (e) { return show(h("h1", {}, "হিসাব খাতা"), h("p", {}, "প্রথমবার লগইন করতে ইন্টারনেট লাগবে।"), btn("আবার চেষ্টা করুন", start)); }
  const [pass, passRow] = field(setup ? "পাসওয়ার্ড" : "নতুন পাসওয়ার্ড দিন (অন্তত ৮ অক্ষর)", { type: "password", required: true });
  show(h("h1", {}, "হিসাব খাতা"), form(async () => {
    const d = await api(setup ? "login" : "setup", { password: pass.value });
    localStorage.setItem("token", d.token); localStorage.removeItem("personKey");
    view = { page: "home" }; await start();
  }, setup ? "লগইন" : "শুরু করুন", passRow), ...codeLogin());
}

// the other person can type or paste the code they were sent
function codeLogin() {
  const [code, codeRow] = field("আপনাকে পাঠানো কোড বা লিংক", { required: true, autocomplete: "off" });
  return [h("h2", {}, "কোড পেয়েছেন?"), form(async () => {
    const k = code.value.trim().split("#k=").pop();
    if (!/^[A-Za-z0-9_-]{32}$/.test(k)) throw new Error("কোডটি ঠিক নেই, পুরোটা কপি করে দিন");
    localStorage.removeItem("token");
    location.hash = "k=" + k;
  }, "আমার হিসাব দেখুন", codeRow)];
}

// ready-made messages; the owner presses send in WhatsApp or mail
function shareLinks(p, k) {
  const message = `আপনার হিসাব দেখতে এই লিংকে যান: ${location.origin}/#k=${k}\n\nঅথবা ${location.origin} খুলে এই কোড দিন: ${k}`;
  let phone = String(p.phone || "").replace(/[০-৯]/g, (c) => "০১২৩৪৫৬৭৮৯".indexOf(c)).replace(/\D/g, "");
  if (/^01\d{9}$/.test(phone)) phone = "88" + phone;
  const link = (label, href) => h("a", { className: "btn ghost", href, target: "_blank", rel: "noopener" }, label);
  return [link("WhatsApp-এ পাঠান", `https://wa.me/${phone}?text=${encodeURIComponent(message)}`),
    link("ইমেইলে পাঠান", `mailto:?subject=${encodeURIComponent("আপনার হিসাবের কোড")}&body=${encodeURIComponent(message)}`)];
}

// approve / void / links change shared records, so they need the internet
const onServer = async (path, body) => { await api(path, body); await sync(); render(); };

function homeView() {
  const { people, pending } = ownerData();
  const owed = people.reduce((s, p) => s + Math.max(p.balance, 0), 0);
  const owe = people.reduce((s, p) => s - Math.min(p.balance, 0), 0);
  const [name, nameRow] = field("নাম", { required: true, maxLength: 60 });
  const [phone, phoneRow] = field("ফোন (না দিলেও চলবে)", { inputMode: "tel", maxLength: 20 });
  show(
    h("div", { className: "row" }, h("h1", {}, "হিসাব খাতা"),
      btn("লগআউট", async () => {
        if (outbox().length && !confirm("কিছু এন্ট্রি এখনো সার্ভারে যায়নি। সেগুলো এই ফোনে থেকে যাবে। লগআউট করবেন?")) return;
        localStorage.removeItem("token"); localStorage.removeItem(CACHE); await start();
      }, true)),
    statusBar(), ...failed(),
    h("div", { className: "card row" },
      h("div", {}, h("div", { className: "muted" }, "আমি পাবো"), h("div", { className: "big plus" }, taka(owed))),
      h("div", {}, h("div", { className: "muted" }, "আমি দেবো"), h("div", { className: "big minus" }, taka(owe)))),
    pending.length ? h("h2", {}, "অনুমোদনের অপেক্ষায়") : null,
    ...pending.map((y) => h("div", { className: "card" },
      h("div", { className: "row" }, h("strong", {}, y.name), h("strong", {}, taka(y.amount))),
      h("p", { className: "muted" }, [y.item && "বাবদ: " + y.item, y.method, y.reference].filter(Boolean).join(" · ")),
      h("div", { className: "row" },
        btn("অনুমোদন", () => onServer("decide", { id: y.id, approve: true })),
        btn("বাতিল", () => onServer("decide", { id: y.id, approve: false }), true)))),
    h("h2", {}, "ব্যক্তিরা"),
    ...people.map((p) => h("button", { className: "card row", onclick: act(() => go({ page: "person", ref: p.ref })) },
      h("span", {}, p.name), balanceLabel(p.balance, false))),
    h("h2", {}, "নতুন ব্যক্তি"),
    form(async () => {
      if (!name.value.trim()) throw new Error("নাম লিখুন");
      const cid = queue("people", { name: name.value.trim(), phone: phone.value });
      await go({ page: "person", ref: "c" + cid });
    }, "যোগ করুন", nameRow, phoneRow));
}

function balanceLabel(b, theirs) {
  if (b === 0) return h("span", { className: "muted" }, "হিসাব পরিশোধ");
  const iGet = b > 0;
  const label = theirs ? (iGet ? "আপনি দেবেন " : "আপনি পাবেন ") : (iGet ? "পাবো " : "দেবো ");
  return h("strong", { className: (theirs ? !iGet : iGet) ? "plus" : "minus" }, label + taka(b));
}

// loans with how much of each is still unpaid
const items = (entries, type) => entries.filter((e) => e.type === type && e.id && !e.voided).map((e) => ({
  ...e, due: e.amount - entries.filter((x) => x.ref_id === e.id && !x.voided).reduce((s, x) => s + x.amount, 0) }));
const itemName = (e) => e.note || e.date;

function pinView() {
  const message = view.pinError;
  const [pin, pinRow] = field("আপনার পিন", { type: "password", inputMode: "numeric", required: true, maxLength: 8 });
  show(h("h1", {}, "হিসাব খাতা"), h("p", {}, message), form(async () => {
    localStorage.setItem(PIN, pin.value); view = { page: "home" }; dirty = false;
    await refresh();
  }, "খুলুন", pinRow));
}

function history(entries, theirs) {
  return entries.map((e) => h("div", { className: "card" + (e.voided ? " void" : "") },
    h("div", { className: "row" }, h("span", {}, (theirs ? THEIR : TYPES)[e.type]), h("strong", {}, taka(e.amount))),
    e.note ? h("div", {}, e.note) : null,
    items(entries, e.type).filter((i) => i.id === e.id && i.due < i.amount && (e.type === "lent" || e.type === "borrowed"))
      .map((i) => h("div", { className: "muted" }, i.due > 0 ? `শোধ ${taka(i.amount - i.due)} · বাকি ${taka(i.due)}` : "✓ পুরো শোধ")),
    h("div", { className: "row muted" }, h("span", {}, [e.date, e.local && "⏳ পাঠানো বাকি", e.ref_id && "বাবদ: " + itemName(entries.find((x) => x.id === e.ref_id) || e)].filter(Boolean).join(" · ")),
      !theirs && !e.voided && e.id ? btn("বাতিল করুন", async () => {
        if (confirm("এই এন্ট্রি বাতিল করবেন?")) await onServer("void", { id: e.id });
      }, true) : null)));
}

function personView(ref) {
  const { people } = ownerData();
  // a person created offline gets a server id after syncing
  const p = people.find((x) => x.ref === ref || "c" + x.client_id === ref);
  if (!p) { view = { page: "home" }; return homeView(); }
  const today = new Date().toLocaleDateString("en-CA");
  const [type, typeRow] = field("ধরন", {}, "select");
  type.append(...Object.entries(TYPES).map(([v, t]) => h("option", { value: v }, t)));
  const [amount, amountRow] = field("টাকা", { inputMode: "decimal", required: true });
  const [date, dateRow] = field("তারিখ", { type: "date", value: today, required: true });
  const [note, noteRow] = field("কী বাবদ (যেমন: বাজার, ভাড়া)", { maxLength: 120 });
  const [refSel, refSelRow] = field("কোন বাবদের টাকা", {}, "select");
  const fillItems = () => {
    const loan = { got_back: "lent", paid_back: "borrowed" }[type.value];
    refSelRow.hidden = !loan;
    refSel.replaceChildren(h("option", { value: "" }, "সব মিলিয়ে"),
      ...(loan ? items(p.entries, loan).filter((i) => i.due > 0).map((i) => h("option", { value: i.id }, `${itemName(i)} — বাকি ${taka(i.due)}`)) : []));
  };
  type.addEventListener("change", fillItems); fillItems();
  const [newName, newNameRow] = field("নাম", { value: p.name, maxLength: 60, required: true });
  const [newPhone, newPhoneRow] = field("ফোন", { value: p.phone || "", inputMode: "tel", maxLength: 20 });
  const [newPin, newPinRow] = field(p.has_pin ? "নতুন পিন (না বদলালে ফাঁকা রাখুন)" : "লিংকের পিন (৪-৮ সংখ্যা, ইচ্ছা হলে)", { type: "password", inputMode: "numeric", maxLength: 8, autocomplete: "new-password" });
  const linkBox = h("input", { readOnly: true, hidden: true });
  const shareBox = h("div", { className: "row" });
  show(
    btn("← ফিরে যান", () => go({ page: "home" }), true),
    h("h1", {}, p.name), statusBar(), ...failed(),
    h("div", { className: "card big" }, balanceLabel(p.balance, false)),
    p.id ? h("div", { className: "card" },
      h("p", { className: "muted" }, "এই লিংক যার কাছে থাকবে সে শুধু তার নিজের হিসাব দেখবে আর পেমেন্টের তথ্য পাঠাতে পারবে।"),
      h("div", { className: "row" },
        btn("লিংক ও কোড বানান", async () => {
          const { key: k } = await api("link", { personId: p.id });
          linkBox.value = location.origin + "/#k=" + k; linkBox.hidden = false; linkBox.select();
          shareBox.replaceChildren(...shareLinks(p, k));
          try { await navigator.clipboard.writeText(linkBox.value); toast("লিংক কপি হয়েছে"); } catch { toast("নিচের লিংকটি কপি করুন"); }
        }),
        btn("লিংক বন্ধ করুন", async () => { await api("link", { personId: p.id, revoke: true }); linkBox.hidden = true; shareBox.replaceChildren(); toast("আগের লিংক বন্ধ হয়েছে"); }, true)),
      linkBox, shareBox) : h("p", { className: "muted" }, "সার্ভারে যাওয়ার পর এই ব্যক্তির লিংক বানানো যাবে।"),
    h("h2", {}, "নতুন এন্ট্রি"),
    form(async () => {
      paisa(amount.value);
      if ((type.value === "lent" || type.value === "borrowed") && !note.value.trim()) throw new Error("কী বাবদ, সেটা লিখুন");
      queue("entry", { refId: Number(refSel.value) || undefined, ...(p.id ? { personId: p.id } : { personClientId: p.client_id }), type: type.value, amount: amount.value, date: date.value, note: note.value });
      toast("সেভ হয়েছে"); render(); refresh();
    }, "সেভ করুন", typeRow, refSelRow, amountRow, noteRow, dateRow),
    h("h2", {}, "ইতিহাস"), ...history(p.entries, false),
    p.id ? h("h2", {}, "নাম ও নিরাপত্তা") : null,
    p.id ? form(async () => {
      await onServer("person", { personId: p.id, name: newName.value, phone: newPhone.value, pin: newPin.value });
      toast("সেভ হয়েছে");
    }, "সেভ করুন", newNameRow, newPhoneRow, newPinRow,
      h("p", { className: "muted" }, p.has_pin ? "পিন চালু আছে।" : "পিন দিলে শুধু লিংক পেলেই কেউ হিসাব দেখতে পারবে না।"),
      p.has_pin ? btn("পিন তুলে দিন", () => onServer("person", { personId: p.id, name: p.name, phone: p.phone, removePin: true }), true) : null) : null);
}

function theirView() {
  if (view.pinError) return pinView();
  const d = load(CACHE, null);
  if (!d) return show(h("h1", {}, "হিসাব খাতা"), h("p", {}, online ? "হিসাব আনা যাচ্ছে না। লিংকটি ঠিক আছে কিনা দেখুন।" : "প্রথমবার খুলতে ইন্টারনেট লাগবে।"));
  const seen = new Set(d.payments.map((y) => y.client_id));
  const waiting = outbox().filter((x) => !x.error && !seen.has(x.clientId))
    .map((x) => ({ amount: paisa(x.body.amount), method: x.body.method, status: "local" }));
  const [amount, amountRow] = field("কত টাকা দিলেন", { inputMode: "decimal", required: true });
  const [method, methodRow] = field("কীভাবে দিলেন", {}, "select");
  method.append(...["বিকাশ", "নগদ", "রকেট", "ব্যাংক", "হাতে নগদ টাকা"].map((m) => h("option", {}, m)));
  const [ref, refRow] = field("ট্রানজ্যাকশন আইডি বা নোট", { maxLength: 80 });
  const payments = [...waiting, ...d.payments];
  const [what, whatRow] = field("কোন বাবদ দিচ্ছেন", {}, "select");
  what.append(h("option", { value: "" }, "সব মিলিয়ে"),
    ...items(d.entries, "lent").filter((i) => i.due > 0).map((i) => h("option", { value: i.id }, `${itemName(i)} — বাকি ${taka(i.due)}`)));
  show(
    h("h1", {}, d.person.name + " — আপনার হিসাব"), statusBar(), ...failed(),
    h("div", { className: "card big" }, balanceLabel(d.balance, true)),
    d.balance > 0 ? h("h2", {}, "পেমেন্টের তথ্য পাঠান") : null,
    d.balance > 0 ? form(async () => {
      paisa(amount.value);
      queue("my/pay", { entryId: Number(what.value) || undefined, amount: amount.value, method: method.value, reference: ref.value });
      toast("জমা হয়েছে। সার্ভারে গিয়ে অনুমোদন হলে বাকি কমবে"); render(); refresh();
    }, "পাঠান", whatRow, amountRow, methodRow, refRow) : null,
    payments.length ? h("h2", {}, "আপনার পাঠানো পেমেন্ট") : null,
    ...payments.map((y) => h("div", { className: "card row" }, h("span", {}, taka(y.amount) + " · " + y.method),
      h("span", { className: "muted" }, y.status === "local" ? "⏳ পাঠানো বাকি" : STATUS[y.status]))),
    h("h2", {}, "ইতিহাস"), ...history(d.entries, true),
    btn("এই ফোন থেকে বের হোন", async () => {
      if (!confirm("বের হলে আবার ঢুকতে কোড বা লিংক লাগবে। বের হবেন?")) return;
      [CACHE, OUTBOX, PIN, "personKey"].forEach((k) => localStorage.removeItem(k));
      location.href = "/";
    }, true));
}

addEventListener("hashchange", () => location.reload());
addEventListener("online", refresh);
addEventListener("offline", () => { online = false; paintStatus(); });
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
setInterval(() => { if (!document.hidden && outbox().some((x) => !x.sent && !x.error)) refresh(); }, 60000);
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js");
start();
