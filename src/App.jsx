import { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";

const uid = () => Math.random().toString(36).slice(2, 9);
const fmt = (n) => Number(n || 0).toLocaleString("ar-EG");
const DAYS_AR = ["الأحد","الاثنين","الثلاثاء","الأربعاء","الخميس","الجمعة","السبت"];
const MONTHS_AR = ["يناير","فبراير","مارس","أبريل","مايو","يونيو","يوليو","أغسطس","سبتمبر","أكتوبر","نوفمبر","ديسمبر"];
const STORAGE_PREFIX = "mo_budget_v3_";
const TEMPLATE_KEY = "mo_budget_template";
const DEBTS_KEY = "mo_budget_debts";

function monthKey(year, month) { return `${STORAGE_PREFIX}${year}_${month}`; }
function loadStore(year, month) { try { return JSON.parse(localStorage.getItem(monthKey(year, month))) || null; } catch { return null; } }
function saveStore(data, backup) { persistLocal(monthKey(data.year, data.month), data, backup); }
function loadTemplate() { try { return JSON.parse(localStorage.getItem(TEMPLATE_KEY)) || null; } catch { return null; } }
function saveTemplate(groups, workDaysCfg) { persistLocal(TEMPLATE_KEY, { groups, workDaysCfg }); }
function loadDebts() { try { return JSON.parse(localStorage.getItem(DEBTS_KEY)) || []; } catch { return []; } }
function saveDebts(debts) { persistLocal(DEBTS_KEY, debts); }

function makeItem(label="بند", unitPrice="", times=1) {
  return { id:uid(), label, unitPrice, timesExpected:times, checkedBoxes:0, extraActual:0, checkedFull:false };
}

const DEFAULT_GROUPS = [
  { id:uid(), name:"البيت", icon:"🏠", budgetShare:"", items:[makeItem("مرة أساسية","2000",1), makeItem("مرة عند الحاجة","",1)] },
  { id:uid(), name:"استثمار أسهم", icon:"📈", budgetShare:"", items:[makeItem("استثمرت","",1)] },
  { id:uid(), name:"حالات طارئة", icon:"🚨", budgetShare:"", items:[makeItem("صندوق طوارئ","",1)] },
  { id:uid(), name:"تليفون", icon:"📱", budgetShare:"", items:[makeItem("شحن باقة","70",4)] },
  { id:uid(), name:"إنترنت البيت", icon:"🌐", budgetShare:"", items:[makeItem("فاتورة النت","",1)] },
  { id:uid(), name:"خروج وفسح", icon:"🎉", budgetShare:"", items:[makeItem("خروجة","500",2), makeItem("خروجة صغيرة","300",4)] },
  { id:uid(), name:"رياضة", icon:"🏸", budgetShare:"", items:[makeItem("بادل","190",4)] },
  { id:uid(), name:"شيء غير متوقع", icon:"⚡", budgetShare:"", items:[makeItem("طارئ","500",1)] },
  { id:uid(), name:"أمور حياتية أخرى", icon:"🌱", budgetShare:"", items:[makeItem("بند","",1)] },
];
const DEFAULT_WORK_CFG = { transportExpected:"50", foodExpected:"50" };

function makeMonthData(year, month, ignoreTemplate) {
  const tmpl = ignoreTemplate ? null : loadTemplate();
  const groups = tmpl ? tmpl.groups.map(g=>({...g, id:uid(), items:g.items.map(it=>({...it,id:uid(),checkedBoxes:0,extraActual:0,checkedFull:false}))})) : DEFAULT_GROUPS.map(g=>({...g,id:uid(),items:g.items.map(it=>({...it,id:uid()}))}));
  const cfg = tmpl ? tmpl.workDaysCfg : DEFAULT_WORK_CFG;
  const daysInMonth = new Date(year, month+1, 0).getDate();
  const days = Array.from({length:daysInMonth},(_,i)=>{ const d=new Date(year,month,i+1); return {id:uid(),day:i+1,dayName:DAYS_AR[d.getDay()],amount:"",note:"",isHoliday:[5,6].includes(d.getDay())}; });
  return { year, month, mode:"plan", totalBudget:"", groups, workDays:{id:uid(), transportExpected:cfg.transportExpected, foodExpected:cfg.foodExpected, days} };
}

function itemExpected(it) { return (parseFloat(it.unitPrice)||0)*(parseInt(it.timesExpected)||0); }
function itemActual(it) {
  if(it.checkedFull) return itemExpected(it) + (parseFloat(it.extraActual)||0);
  return (parseFloat(it.unitPrice)||0)*(it.checkedBoxes||0) + (parseFloat(it.extraActual)||0);
}
function groupExpected(g) { return g.items.reduce((s,it)=>s+itemExpected(it),0); }
function groupActual(g) { return g.items.reduce((s,it)=>s+itemActual(it),0); }

// ── Cloud sync ────────────────────────────────────────────────────────────────
// Data is encrypted on this device before upload. The key is made here, never sent, and never in this code;
// the recovery file is the only copy outside this browser.
const SYNC_URL = "https://script.google.com/macros/s/AKfycbzO2xuNmXZnKPyHE0ynH7wP7X3MaUSHtcGhwoGHH37m4uRn6r2kK8CFnzJCH8mq07BtNw/exec";
const SYNC_CFG_KEY = "mo_budget_sync_cfg";
const SYNC_META_KEY = "mo_budget_sync_meta";
const KEY_SAVED = "mo_budget_key_saved";
const KEY_PENDING = "mo_budget_key_pending";
const keySaved = () => localStorage.getItem(KEY_SAVED) === "1";
const isSyncKey = (k) => k === TEMPLATE_KEY || k === DEBTS_KEY || /^mo_budget_v3_\d+_\d+$/.test(k);
const readJSON = (k, fb) => { try { return JSON.parse(localStorage.getItem(k)) ?? fb; } catch { return fb; } };
const getCfg = () => readJSON(SYNC_CFG_KEY, null);
const getMeta = () => readJSON(SYNC_META_KEY, {});
function patchMeta(key, patch) { const m = getMeta(); m[key] = { ...m[key], ...patch }; localStorage.setItem(SYNC_META_KEY, JSON.stringify(m)); }

const sync = { state: "idle", error: "", last: 0, conflicts: [], subs: new Set(), timer: null, running: null, again: false };
function setSync(p) { Object.assign(sync, p); sync.subs.forEach(f => f()); }
function useSync() { const [, r] = useState(0); useEffect(() => { const f = () => r(x => x + 1); sync.subs.add(f); return () => sync.subs.delete(f); }, []); return sync; }
const announce = (keys) => window.dispatchEvent(new CustomEvent("mo-data", { detail: keys }));

// Every user edit goes through here: save locally, mark as not uploaded yet, schedule the upload.
function persistLocal(key, value, backup = false) {
  const raw = JSON.stringify(value);
  try { localStorage.setItem(key, raw); } catch { setSync({ state: "error", error: "المتصفح رفض يحفظ — صدّر نسخة دلوقتي" }); return; }
  patchMeta(key, { dirty: Date.now(), ...(backup ? { backup: true } : {}) });
  if (getCfg()) { setSync({ state: "pending" }); clearTimeout(sync.timer); sync.timer = setTimeout(syncNow, 2000); }
}

const b64 = (buf) => { const u = new Uint8Array(buf); let s = ""; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const randB64 = () => b64(crypto.getRandomValues(new Uint8Array(32)));
const aesKey = (cfg) => crypto.subtle.importKey("raw", unb64(cfg.key), "AES-GCM", false, ["encrypt", "decrypt"]);
async function encrypt(cfg, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(cfg), new TextEncoder().encode(text)));
  const all = new Uint8Array(12 + ct.length); all.set(iv); all.set(ct, 12); return b64(all);
}
async function decrypt(cfg, blob) {
  const u = unb64(blob);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: u.slice(0, 12) }, await aesKey(cfg), u.slice(12)));
}
async function api(cfg, action, extra = {}) {
  const r = await fetch(SYNC_URL, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ action, auth: cfg?.auth, ...extra }) });
  return r.json();
}
async function call(cfg, action, extra) {
  const j = await api(cfg, action, extra);
  if (!j.ok) throw new Error(j.error === "auth" ? "المفتاح ده مش مقبول — افتح ملف الاسترجاع الصح" : j.error);
  return j;
}

// An untouched auto-generated month (or an empty debts list) must never win over real data.
function monthSig(d) {
  return JSON.stringify([d.totalBudget || "", String(d.workDays.transportExpected), String(d.workDays.foodExpected),
    d.groups.map(g => [g.name, g.icon, g.budgetShare || "", g.items.map(i => [i.label, String(i.unitPrice), String(i.timesExpected), i.checkedBoxes || 0, i.extraActual || 0, !!i.checkedFull])]),
    d.workDays.days.map(x => [x.day, x.amount || "", x.note || ""])]);
}
function isBlank(key, raw) {
  try {
    const v = JSON.parse(raw);
    if (key === DEBTS_KEY) return !v || !v.length;
    if (key === TEMPLATE_KEY) return !v;
    const s = monthSig(v);
    return s === monthSig(makeMonthData(v.year, v.month)) || s === monthSig(makeMonthData(v.year, v.month, true));
  } catch { return true; }
}

function syncNow() {
  clearTimeout(sync.timer);
  if (sync.running) { sync.again = true; return sync.running; }
  sync.running = doSync().finally(() => { sync.running = null; if (sync.again) { sync.again = false; syncNow(); } });
  return sync.running;
}

async function doSync() {
  const cfg = getCfg();
  if (!cfg) return;
  setSync({ state: "saving", error: "" });
  try {
    const { rows } = await call(cfg, "getAll");
    const pulled = [], conflicts = [], remote = {};
    let unreadable = false;
    for (const row of rows) {
      if (!isSyncKey(row.key)) continue;
      remote[row.key] = row.u;
      let text;
      if (getMeta()[row.key]?.base === row.u && localStorage.getItem(row.key) !== null) continue;
      try { text = await decrypt(cfg, row.blob); JSON.parse(text); } catch { unreadable = true; conflicts.push({ key: row.key, bad: true }); continue; }
      const local = localStorage.getItem(row.key), m = getMeta()[row.key] || {};
      const dirty = local !== null && (m.dirty || !m.base);
      if (!dirty || local === text || isBlank(row.key, local)) {
        localStorage.setItem(row.key, text); patchMeta(row.key, { base: row.u, dirty: 0, backup: false });
        if (local !== text) pulled.push(row.key);
      } else if (isBlank(row.key, text)) patchMeta(row.key, { base: row.u, dirty: m.dirty || Date.now() });
      else conflicts.push({ key: row.key, u: row.u, text });
    }
    if (pulled.length) announce(pulled);
    const held = new Set(conflicts.map(c => c.key));
    for (const key of Object.keys(localStorage).filter(isSyncKey)) {
      if (held.has(key)) continue;
      const raw = localStorage.getItem(key), m = getMeta()[key] || {};
      const missing = remote[key] === undefined;
      if (!m.dirty && !missing) continue;
      if (missing && !m.dirty && isBlank(key, raw)) continue;
      const res = await api(cfg, "put", { key, blob: await encrypt(cfg, raw), u: Date.now(), base: remote[key] || 0, backup: !!m.backup });
      if (res.error === "conflict") { sync.again = true; continue; }
      if (!res.ok) throw new Error(res.error);
      const unchanged = localStorage.getItem(key) === raw;
      patchMeta(key, { base: res.u, ...(unchanged ? { dirty: 0, backup: false } : {}) });
      if (!unchanged) sync.again = true;
    }
    const real = conflicts.filter(c => !c.bad);
    setSync({ state: unreadable ? "error" : real.length ? "conflict" : "ok", error: unreadable ? "فيه نسخة على Google مش بتتقري — ما لمسناهاش" : "", conflicts: real, last: Date.now() });
  } catch (e) {
    setSync({ state: "error", error: navigator.onLine === false ? "مفيش إنترنت — هيتحفظ على Google أول ما يرجع" : String(e.message || e) });
  }
}

async function createKey() {
  // Kept until the script confirms it: if the connection drops half way, the next try uses the same key.
  const cfg = readJSON(KEY_PENDING, null) || { auth: randB64(), key: randB64() };
  localStorage.setItem(KEY_PENDING, JSON.stringify(cfg));
  const j = await api(cfg, "create");
  if (!j.ok) {
    const mine = j.error === "exists" && (await api(cfg, "getAll")).ok;
    if (!mine) { localStorage.removeItem(KEY_PENDING); throw new Error(j.error === "exists" ? "فيه مفتاح متسجل قبل كده — اعمل refresh" : j.error); }
  }
  localStorage.removeItem(KEY_SAVED); localStorage.setItem(SYNC_CFG_KEY, JSON.stringify(cfg)); localStorage.removeItem(KEY_PENDING);
}
async function openKeyFile(file) {
  let k;
  try { k = JSON.parse(await file.text()); } catch { throw new Error("ده مش ملف الاسترجاع"); }
  if (k?.groups) throw new Error("ده ملف شهر متصدّر، مش ملف الاسترجاع");
  if (k?.app !== "mo-budget-key" || !k.auth || !k.key) throw new Error("ده مش ملف الاسترجاع");
  const cfg = { auth: k.auth, key: k.key };
  const { rows } = await call(cfg, "getAll");
  if (rows[0]) await decrypt(cfg, rows[0].blob).catch(() => { throw new Error("الملف ده مش بيفتح الداتا"); });
  localStorage.setItem(SYNC_CFG_KEY, JSON.stringify(cfg)); localStorage.setItem(KEY_SAVED, "1");
  await syncNow();
}
const keyFile = () => new File([JSON.stringify({ app: "mo-budget-key", note: "ملف استرجاع ميزانية Mo. اللي معاه الملف ده يقدر يقرا بياناتك.", ...getCfg() }, null, 2)], "mo-budget-recovery.txt", { type: "text/plain" });
function downloadKey() {
  const url = URL.createObjectURL(keyFile()), a = document.createElement("a");
  a.href = url; a.download = "mo-budget-recovery.txt"; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10000);
}
const canShareKey = () => { try { return !!navigator.canShare?.({ files: [keyFile()] }); } catch { return false; } };

async function resolveConflict(c, useLocal) {
  const cfg = getCfg();
  if (useLocal) patchMeta(c.key, { base: c.u, dirty: Date.now(), backup: true });
  else {
    await call(cfg, "addBackup", { key: c.key, u: Date.now(), blob: await encrypt(cfg, localStorage.getItem(c.key)) });
    localStorage.setItem(c.key, c.text); patchMeta(c.key, { base: c.u, dirty: 0, backup: false }); announce([c.key]);
  }
  setSync({ conflicts: sync.conflicts.filter(x => x !== c) });
  await syncNow();
}

function keyLabel(k) {
  if (k === TEMPLATE_KEY) return "Template الشهور الجديدة";
  if (k === DEBTS_KEY) return "دفتر الديون";
  const [y, m] = k.slice(STORAGE_PREFIX.length).split("_").map(Number);
  return `${MONTHS_AR[m]} ${y}`;
}
function describe(key, raw) {
  try {
    const v = JSON.parse(raw);
    if (key === DEBTS_KEY) return `${fmt(v.length)} دين`;
    if (key === TEMPLATE_KEY) return `${fmt(v.groups.length)} مجموعة`;
    return `الفعلي ${fmt(v.groups.reduce((s, g) => s + groupActual(g), 0) + v.workDays.days.reduce((s, d) => s + (parseFloat(d.amount) || 0), 0))} ج`;
  } catch { return ""; }
}
const when = (t) => new Date(t).toLocaleString("ar-EG", { dateStyle: "medium", timeStyle: "short" });
const cardStyle = { background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 16, padding: 16, marginBottom: 14 };
const bigBtn = { width: "100%", padding: "11px", borderRadius: 10, background: "rgba(108,92,231,0.35)", border: "1px solid rgba(108,92,231,0.6)", color: "#fff", cursor: "pointer", fontFamily: "inherit", fontSize: 14, fontWeight: 700 };
const smallBtn = { background: "rgba(255,255,255,0.08)", border: "1px solid rgba(255,255,255,0.15)", borderRadius: 10, color: "#fff", cursor: "pointer", padding: "6px 12px", fontSize: 13, fontFamily: "inherit" };

const noteStyle = { fontSize: 13, color: "rgba(255,255,255,0.65)", lineHeight: 1.8, marginBottom: 12 };
function KeyButtons() {
  return <>
    <button type="button" onClick={downloadKey} style={bigBtn}>نزّل ملف الاسترجاع</button>
    {canShareKey() && <button type="button" onClick={() => navigator.share({ files: [keyFile()] }).catch(() => {})} style={{ ...bigBtn, marginTop: 8 }}>احفظه في مكان تاني</button>}
  </>;
}

// First run: make the key and save the file. Wiped browser or new device: open the file.
function KeyGate({ onDone }) {
  const [step, setStep] = useState(getCfg() ? "save" : "check");
  const [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const pick = useRef();
  function check() { setErr(""); setStep("check"); api(null, "status").then(j => { if (!j.ok) throw 0; setStep(j.ready && !localStorage.getItem(KEY_PENDING) ? "open" : "new"); }).catch(() => setErr("مش قادر أوصل لـ Google. اتأكد من الإنترنت.")); }
  useEffect(() => { if (step === "check") check(); }, []);
  async function run(f) { setBusy(true); setErr(""); try { await f(); } catch (x) { setErr(x instanceof TypeError ? "مش قادر أوصل لـ Google. جرّب تاني." : String(x.message || x)); } setBusy(false); }
  const title = { check: "ثواني...", new: "☁️ شغّل الحفظ على Google", save: "🔑 احفظ ملف الاسترجاع", open: "🔑 الداتا مش على الجهاز ده" }[step];
  return (
    <div style={cardStyle}>
      <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 8 }}>{title}</div>
      {step === "new" && <>
        <div style={noteStyle}>الشهور هتتقفل بمفتاح على جهازك وبعدها تتحفظ على Google. هينزل لك ملف استرجاع، ده اللي بيرجّع الداتا لو المتصفح اتمسح.</div>
        <button disabled={busy} onClick={() => run(async () => { await createKey(); setStep("save"); downloadKey(); syncNow(); })} style={{ ...bigBtn, opacity: busy ? 0.5 : 1 }}>{busy ? "ثواني..." : "ابدأ"}</button>
      </>}
      {step === "save" && <>
        <div style={noteStyle}>احفظه في مكانين برّه المتصفح، زي الموبايل وفلاشة. لو المتصفح اتمسح والملف ضاع، الداتا مش هترجع. اللي معاه الملف يقدر يقرا بياناتك.</div>
        <KeyButtons />
        <button onClick={() => { localStorage.setItem(KEY_SAVED, "1"); onDone(); }} style={{ ...bigBtn, marginTop: 8, background: "rgba(78,205,196,0.2)", border: "1px solid rgba(78,205,196,0.5)" }}>حفظته، افتح الميزانية</button>
      </>}
      {step === "open" && <>
        <div style={noteStyle}>لو كنت بتستخدم الميزانية قبل كده، افتح ملف الاسترجاع (mo-budget-recovery.txt) والشهور اللي على Google هترجع.</div>
        <input ref={pick} type="file" aria-label="ملف الاسترجاع" style={{ display: "none" }} onChange={e => { const f = e.target.files[0]; e.target.value = ""; if (f) run(async () => { await openKeyFile(f); onDone(); }); }} />
        <button disabled={busy} onClick={() => pick.current.click()} style={{ ...bigBtn, opacity: busy ? 0.5 : 1 }}>{busy ? "بيرجّع الشهور..." : "افتح ملف الاسترجاع"}</button>
      </>}
      {err && <div role="alert" style={{ color: "#FF6B6B", fontSize: 13, marginTop: 10 }}>{err}</div>}
      {step === "check" && err && <button onClick={check} style={{ ...bigBtn, marginTop: 10 }}>جرّب تاني</button>}
    </div>
  );
}

function SyncPage({ onClose, showToast, onExport, onImport }) {
  const s = useSync();
  const [list, setList] = useState(null), [err, setErr] = useState(""), [ask, setAsk] = useState(null);
  const connected = !!getCfg() && keySaved(), pick = useRef();
  async function load() { setErr(""); try { setList((await call(getCfg(), "backups")).list.filter(b => isSyncKey(b.key)).reverse()); } catch (e) { setErr(String(e.message || e)); } }
  async function restore(b) {
    setAsk(null);
    try {
      const cfg = getCfg(), r = await call(cfg, "getBackup", { at: b.at });
      persistLocal(b.key, JSON.parse(await decrypt(cfg, r.blob)), true); announce([b.key]); await syncNow(); showToast("✅ النسخة رجعت"); load();
    } catch (e) { setErr(String(e.message || e)); }
  }
  return (
    <div>
      {ask && <ConfirmDialog message={`ترجّع ${keyLabel(ask.key)} لنسخة ${when(ask.u)}؟ النسخة الحالية هتتحفظ في القايمة.`} onConfirm={() => restore(ask)} onCancel={() => setAsk(null)} />}
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
        <button onClick={onClose} style={smallBtn}>← رجوع</button>
        <div style={{ flex: 1, fontSize: 15, fontWeight: 700 }}>☁️ الحفظ على Google</div>
      </div>
      {!connected ? <KeyGate onDone={() => showToast("✅ الحفظ شغال")} /> : <>
        <div style={cardStyle}>
          <SyncLine />
          <button onClick={() => syncNow()} disabled={s.state === "saving"} style={{ ...bigBtn, marginTop: 12 }}>احفظ دلوقتي</button>
        </div>
        <div style={cardStyle}>
          <div style={{ fontWeight: 700, marginBottom: 6 }}>النسخ القديمة (آخر 30 يوم)</div>
          {list === null && <button onClick={load} style={{ ...bigBtn, marginTop: 6 }}>اعرض النسخ</button>}
          {list && !list.length && <div style={{ fontSize: 13, color: "rgba(255,255,255,0.5)" }}>لسه مفيش نسخ قديمة. أول واحدة هتظهر بعد أول تعديل.</div>}
          {list && list.map(b => <div key={b.at} style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 0", borderTop: "1px solid rgba(255,255,255,0.07)" }}>
            <div style={{ flex: 1 }}><div style={{ fontSize: 14 }}>{keyLabel(b.key)}</div><div style={{ fontSize: 11, color: "rgba(255,255,255,0.45)" }}>{when(b.u)}</div></div>
            <button onClick={() => setAsk(b)} style={smallBtn}>رجّعها</button>
          </div>)}
          {err && <div role="alert" style={{ color: "#FF6B6B", fontSize: 13, marginTop: 8 }}>{err}</div>}
        </div>
        <div style={cardStyle}>
          <div style={{ fontWeight: 700, marginBottom: 6 }}>🔑 ملف الاسترجاع</div>
          <div style={noteStyle}>بيرجّع الداتا لو المتصفح اتمسح، وبيفتحها على جهاز تاني.</div>
          <KeyButtons />
        </div>
      </>}
      <div style={cardStyle}>
        <div style={{ fontWeight: 700, marginBottom: 6 }}>نسخة يدوية من الشهر المفتوح</div>
        <div style={noteStyle}>مش محتاجها في العادي. الملف ده مش مشفّر.</div>
        <div style={{ display: "flex", gap: 8 }}>
          <button onClick={onExport} style={{ ...smallBtn, flex: 1 }}>📤 تصدير</button>
          <button onClick={() => pick.current.click()} style={{ ...smallBtn, flex: 1 }}>📥 استيراد</button>
          <input ref={pick} type="file" accept=".json" aria-label="استيراد شهر" onChange={onImport} style={{ display: "none" }} />
        </div>
      </div>
    </div>
  );
}

function SyncLine({ onClick }) {
  const s = useSync();
  if (!SYNC_URL) return null;
  const on = !!getCfg();
  const [c, t] = !on ? ["#FF6B6B", "⚠️ الحفظ على Google مش شغال — دوس هنا"]
    : s.state === "error" ? ["#FF6B6B", `⚠️ ${s.error}`]
    : s.state === "conflict" ? ["#FFE66D", "⚠️ فيه نسختين مختلفتين، اختار واحدة"]
    : s.state === "ok" ? ["#4ECDC4", `☁️ محفوظ على Google · ${new Date(s.last).toLocaleTimeString("ar-EG", { timeStyle: "short" })}`]
    : ["#FFE66D", "☁️ بيتحفظ على Google..."];
  return <div role="status" onClick={onClick} style={{ textAlign: "center", fontSize: 12, color: c, cursor: onClick ? "pointer" : "default", marginBottom: onClick ? 14 : 0 }}>{t}</div>;
}

function ConflictDialog() {
  const s = useSync(), c = s.conflicts[0];
  const [busy, setBusy] = useState(false), [err, setErr] = useState("");
  if (!c) return null;
  async function pick(local) { setBusy(true); setErr(""); try { await resolveConflict(c, local); } catch (e) { setErr(String(e.message || e)); } setBusy(false); }
  return (
    <div role="dialog" aria-modal="true" style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.75)", zIndex: 1100, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
      <div style={{ background: "#1a1a2e", border: "1px solid rgba(255,255,255,0.15)", borderRadius: 16, padding: 20, maxWidth: 360, width: "100%", color: "#fff", direction: "rtl", fontFamily: "'Cairo','Segoe UI',sans-serif" }}>
        <div style={{ fontWeight: 700, marginBottom: 8 }}>فيه نسختين من {keyLabel(c.key)}</div>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.6)", marginBottom: 14, lineHeight: 1.7 }}>اختار اللي تكمّل عليها. التانية هتتحفظ في النسخ القديمة.</div>
        <button disabled={busy} onClick={() => pick(true)} style={{ ...bigBtn, marginBottom: 8 }}>اللي على الجهاز ده · {describe(c.key, localStorage.getItem(c.key))}</button>
        <button disabled={busy} onClick={() => pick(false)} style={bigBtn}>اللي على Google · {describe(c.key, c.text)}</button>
        {err && <div role="alert" style={{ color: "#FF6B6B", fontSize: 13, marginTop: 10 }}>{err}</div>}
      </div>
    </div>
  );
}

// The first version kept one month under "mo_budget_v3"; later versions stopped reading it. Bring it back.
function rescueOldKey() {
  try {
    const old = JSON.parse(localStorage.getItem("mo_budget_v3"));
    if (!old?.groups || !old.workDays?.days || old.year === undefined || old.month === undefined) return;
    if (localStorage.getItem(monthKey(old.year, old.month)) !== null) return;
    saveStore({ mode: "plan", totalBudget: "", ...old });
  } catch {}
}

// ── inputs ────────────────────────────────────────────────────────────────────
function NumInput({value,onChange,placeholder="0",style={}}) {
  return <input type="number" value={value} onChange={e=>onChange(e.target.value)} placeholder={placeholder}
    style={{background:"rgba(255,255,255,0.07)",border:"1px solid rgba(255,255,255,0.13)",borderRadius:8,color:"#fff",fontSize:13,padding:"5px 8px",width:"100%",fontFamily:"inherit",direction:"rtl",...style}}/>;
}
function TxtInput({value,onChange,placeholder="",style={}}) {
  return <input type="text" value={value} onChange={e=>onChange(e.target.value)} placeholder={placeholder}
    style={{background:"rgba(255,255,255,0.07)",border:"1px solid rgba(255,255,255,0.13)",borderRadius:8,color:"#fff",fontSize:13,padding:"5px 8px",width:"100%",fontFamily:"inherit",direction:"rtl",...style}}/>;
}

// The light theme's CSS filter makes position:fixed follow the page, not the screen, so pop-ups are drawn on <body>.
function OnScreen({children}) {
  const light=localStorage.getItem("mo_budget_theme")==="light";
  return createPortal(<div style={{direction:"rtl",fontFamily:"'Cairo','Segoe UI',sans-serif",color:"#fff"}}>{children(light?"invert(1) hue-rotate(180deg)":"none")}</div>,document.body);
}

// ── Confirm Dialog ────────────────────────────────────────────────────────────
function ConfirmDialog({message, onConfirm, onCancel}) {
  return <OnScreen>{filter=>(
    <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.7)",zIndex:1000,display:"flex",alignItems:"center",justifyContent:"center",padding:20}}>
      <div role="dialog" aria-modal="true" style={{filter,background:"#1a1a2e",border:"1px solid rgba(255,255,255,0.15)",borderRadius:16,padding:24,maxWidth:320,width:"100%",textAlign:"center"}}>
        <div style={{fontSize:32,marginBottom:12}}>⚠️</div>
        <div style={{fontSize:15,marginBottom:20,color:"#fff",lineHeight:1.5}}>{message}</div>
        <div style={{display:"flex",gap:10}}>
          <button onClick={onCancel} style={{flex:1,padding:"10px",borderRadius:10,background:"rgba(255,255,255,0.08)",border:"1px solid rgba(255,255,255,0.15)",color:"#fff",cursor:"pointer",fontFamily:"inherit",fontSize:14}}>لأ، رجّع</button>
          <button onClick={onConfirm} style={{flex:1,padding:"10px",borderRadius:10,background:"rgba(255,107,107,0.3)",border:"1px solid rgba(255,107,107,0.5)",color:"#fff",cursor:"pointer",fontFamily:"inherit",fontSize:14,fontWeight:700}}>أيوه، كمّل</button>
        </div>
      </div>
    </div>
  )}</OnScreen>;
}

// ── CheckBoxRow ───────────────────────────────────────────────────────────────
function CheckBoxRow({item,onChange}) {
  const n=parseInt(item.timesExpected)||0;
  if(n===0) return null;
  function toggle(idx){ const newCount=item.checkedBoxes===idx+1?idx:idx+1; onChange({...item,checkedBoxes:newCount,checkedFull:false}); }
  return (
    <div style={{display:"flex",flexWrap:"wrap",gap:6,marginTop:6,alignItems:"center"}}>
      {Array.from({length:n},(_,i)=>{ const checked=i<item.checkedBoxes; return (
        <button key={i} onClick={()=>toggle(i)} style={{width:22,height:22,borderRadius:5,flexShrink:0,cursor:"pointer",background:checked?"#4ECDC4":"transparent",border:`2px solid ${checked?"#4ECDC4":"rgba(255,255,255,0.25)"}`,display:"flex",alignItems:"center",justifyContent:"center"}}>
          {checked&&<span style={{color:"#000",fontSize:11,fontWeight:900}}>✓</span>}
        </button>);
      })}
      {item.checkedBoxes>0&&<span style={{fontSize:11,color:"rgba(78,205,196,0.7)",marginRight:4}}>{item.checkedBoxes}/{n} × {fmt(parseFloat(item.unitPrice)||0)} = {fmt((parseFloat(item.unitPrice)||0)*item.checkedBoxes)} ج</span>}
    </div>
  );
}

// ── ItemRow ───────────────────────────────────────────────────────────────────
function ItemRow({item,onChange,onDelete,mode}) {
  const expected=itemExpected(item);
  const actual=itemActual(item);
  const overBudget=actual>expected&&expected>0;
  return (
    <div style={{background:overBudget?"rgba(255,107,107,0.07)":item.checkedBoxes>0||item.checkedFull?"rgba(78,205,196,0.06)":"rgba(255,255,255,0.03)",border:`1px solid ${overBudget?"rgba(255,107,107,0.25)":item.checkedBoxes>0||item.checkedFull?"rgba(78,205,196,0.18)":"rgba(255,255,255,0.06)"}`,borderRadius:10,padding:"9px 10px",marginBottom:7}}>
      <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:6}}>
        <TxtInput value={item.label} onChange={v=>onChange({...item,label:v})} placeholder="اسم البند"/>
        <button onClick={onDelete} style={{background:"rgba(255,107,107,0.15)",border:"none",borderRadius:6,color:"#FF6B6B",cursor:"pointer",padding:"3px 7px",fontSize:12,flexShrink:0}}>✕</button>
      </div>
      <div style={{display:"flex",gap:6,alignItems:"flex-end"}}>
        <div style={{flex:1}}>
          <div style={{fontSize:10,color:"rgba(255,255,255,0.35)",marginBottom:3}}>سعر الوحدة</div>
          <NumInput value={item.unitPrice} onChange={v=>onChange({...item,unitPrice:v})}/>
        </div>
        {mode==="plan"&&<div style={{width:54}}>
          <div style={{fontSize:10,color:"rgba(255,255,255,0.35)",marginBottom:3}}>× مرات</div>
          <NumInput value={item.timesExpected} onChange={v=>onChange({...item,timesExpected:v,checkedBoxes:Math.min(item.checkedBoxes,parseInt(v)||0)})}/>
        </div>}
        {mode==="budget"&&(
          <div style={{flexShrink:0,display:"flex",alignItems:"center",marginBottom:2}}>
            <button onClick={()=>onChange({...item,checkedFull:!item.checkedFull,checkedBoxes:0})} style={{width:24,height:24,borderRadius:6,cursor:"pointer",background:item.checkedFull?"#4ECDC4":"transparent",border:`2px solid ${item.checkedFull?"#4ECDC4":"rgba(255,255,255,0.25)"}`,display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>
              {item.checkedFull&&<span style={{color:"#000",fontSize:12,fontWeight:900}}>✓</span>}
            </button>
          </div>
        )}
        <div style={{flex:1}}>
          <div style={{fontSize:10,color:"rgba(255,255,255,0.35)",marginBottom:3}}>زيادة يدوية</div>
          <NumInput value={item.extraActual||""} onChange={v=>onChange({...item,extraActual:parseFloat(v)||0})} placeholder="0" style={{borderColor:item.extraActual?"rgba(255,230,109,0.4)":undefined}}/>
        </div>
        <div style={{textAlign:"center",minWidth:52}}>
          <div style={{fontSize:10,color:"rgba(255,255,255,0.35)",marginBottom:3}}>متوقع</div>
          <div style={{fontSize:12,color:"rgba(255,255,255,0.5)"}}>{fmt(expected)} ج</div>
        </div>
      </div>
      {mode==="plan"&&<CheckBoxRow item={item} onChange={onChange}/>}
      {actual>0&&<div style={{marginTop:6,fontSize:11,color:overBudget?"#FF6B6B":"#4ECDC4",textAlign:"left"}}>الفعلي: {fmt(actual)} ج {overBudget?"⚠️ تجاوزت":"✓"}</div>}
    </div>
  );
}

// ── GroupCard ─────────────────────────────────────────────────────────────────
function GroupCard({group,onChange,onDelete,onMoveUp,onMoveDown,mode,budgetShare,onBudgetShareChange,isFirst,isLast}) {
  const [open,setOpen]=useState(true);
  const exp=groupExpected(group);
  const act=groupActual(group);
  const diff=exp-act;
  function updateItem(idx,updated){onChange({...group,items:group.items.map((it,i)=>i===idx?updated:it)});}
  function addItem(){onChange({...group,items:[...group.items,makeItem()]});}
  function removeItem(idx){onChange({...group,items:group.items.filter((_,i)=>i!==idx)});}
  const checkedCount=group.items.reduce((s,it)=>s+(it.checkedBoxes||0),0);
  const totalTimes=group.items.reduce((s,it)=>s+(parseInt(it.timesExpected)||0),0);
  return (
    <div style={{background:"rgba(255,255,255,0.04)",borderRadius:16,border:"1px solid rgba(255,255,255,0.08)",marginBottom:12,overflow:"hidden"}}>
      <div style={{display:"flex",alignItems:"center",padding:"12px 14px",gap:10}}>
        <div style={{display:"flex",flexDirection:"column",gap:3}}>
          <button onClick={onMoveUp} disabled={isFirst} style={{background:"none",border:"none",color:isFirst?"rgba(255,255,255,0.15)":"rgba(255,255,255,0.5)",cursor:isFirst?"default":"pointer",fontSize:12,padding:"1px 4px",lineHeight:1}}>▲</button>
          <button onClick={onMoveDown} disabled={isLast} style={{background:"none",border:"none",color:isLast?"rgba(255,255,255,0.15)":"rgba(255,255,255,0.5)",cursor:isLast?"default":"pointer",fontSize:12,padding:"1px 4px",lineHeight:1}}>▼</button>
        </div>
        <span style={{fontSize:20,cursor:"pointer"}} onClick={()=>setOpen(o=>!o)}>{group.icon}</span>
        <div style={{flex:1,cursor:"pointer"}} onClick={()=>setOpen(o=>!o)}>
          <div style={{fontWeight:700,fontSize:14}}>{group.name}</div>
          <div style={{fontSize:11,color:"rgba(255,255,255,0.4)",marginTop:2}}>{mode==="plan"?`${checkedCount}/${totalTimes} مرة`:""} · فعلي {fmt(act)} ج</div>
        </div>
        <div style={{textAlign:"left",cursor:"pointer"}} onClick={()=>setOpen(o=>!o)}>
          <div style={{fontSize:13,fontWeight:700,color:diff>=0?"#4ECDC4":"#FF6B6B"}}>{diff>=0?"+":""}{fmt(diff)} ج</div>
          <div style={{fontSize:10,color:"rgba(255,255,255,0.3)"}}>من {fmt(exp)} ج</div>
        </div>
        <span style={{color:"rgba(255,255,255,0.3)",fontSize:16,cursor:"pointer"}} onClick={()=>setOpen(o=>!o)}>{open?"▲":"▼"}</span>
      </div>
      {open&&<div style={{padding:"0 14px 14px"}}>
        <div style={{display:"flex",gap:8,marginBottom:10}}>
          <TxtInput value={group.icon} onChange={v=>onChange({...group,icon:v})} placeholder="🏠" style={{width:44}}/>
          <TxtInput value={group.name} onChange={v=>onChange({...group,name:v})} placeholder="اسم المجموعة"/>
          {mode==="budget"&&<NumInput value={budgetShare} onChange={onBudgetShareChange} placeholder="نصيب ج" style={{width:90}}/>}
        </div>
        {mode==="budget"&&budgetShare&&<div style={{background:"rgba(255,230,109,0.07)",border:"1px solid rgba(255,230,109,0.15)",borderRadius:10,padding:"8px 12px",marginBottom:10,fontSize:12,color:"rgba(255,230,109,0.8)"}}>ميزانية المجموعة: {fmt(budgetShare)} ج</div>}
        {group.items.map((it,idx)=><ItemRow key={it.id} item={it} mode={mode} onChange={updated=>updateItem(idx,updated)} onDelete={()=>removeItem(idx)}/>)}
        <button onClick={addItem} style={{width:"100%",padding:"8px",borderRadius:9,background:"rgba(255,255,255,0.04)",border:"1px dashed rgba(255,255,255,0.15)",color:"rgba(255,255,255,0.4)",cursor:"pointer",fontSize:12,fontFamily:"inherit"}}>+ إضافة بند</button>
        <button onClick={onDelete} style={{marginTop:8,width:"100%",padding:"6px",background:"rgba(255,107,107,0.08)",border:"1px solid rgba(255,107,107,0.2)",borderRadius:8,color:"rgba(255,107,107,0.7)",cursor:"pointer",fontSize:11,fontFamily:"inherit"}}>🗑️ حذف المجموعة</button>
      </div>}
    </div>
  );
}

// ── WorkDaysCard ──────────────────────────────────────────────────────────────
function WorkDaysCard({workDays,onChange}) {
  const [open,setOpen]=useState(false);
  const totalActual=workDays.days.reduce((s,d)=>s+(parseFloat(d.amount)||0),0);
  const avgExp=(parseFloat(workDays.transportExpected)||0)+(parseFloat(workDays.foodExpected)||0);
  const wrkExp=avgExp*5*4;
  const workCount=workDays.days.filter(d=>!d.isHoliday&&parseFloat(d.amount)>0).length;
  function updateDay(idx,field,val){onChange({...workDays,days:workDays.days.map((d,i)=>i===idx?{...d,[field]:val}:d)});}
  return (
    <div style={{background:"rgba(255,255,255,0.04)",borderRadius:16,border:"1px solid rgba(255,255,255,0.08)",marginBottom:12,overflow:"hidden"}}>
      <div style={{display:"flex",alignItems:"center",padding:"12px 14px",cursor:"pointer",gap:10}} onClick={()=>setOpen(o=>!o)}>
        <span style={{fontSize:20}}>🗓️</span>
        <div style={{flex:1}}>
          <div style={{fontWeight:700,fontSize:14}}>أيام الشهر</div>
          <div style={{fontSize:11,color:"rgba(255,255,255,0.4)",marginTop:2}}>{workCount} يوم · متوسط {fmt(avgExp)} ج/يوم</div>
        </div>
        <div style={{textAlign:"left"}}>
          <div style={{fontSize:13,fontWeight:700,color:totalActual>wrkExp?"#FF6B6B":"#4ECDC4"}}>{fmt(totalActual)} ج</div>
          <div style={{fontSize:10,color:"rgba(255,255,255,0.3)"}}>من {fmt(wrkExp)} ج</div>
        </div>
        <span style={{color:"rgba(255,255,255,0.3)",fontSize:16,marginRight:4}}>{open?"▲":"▼"}</span>
      </div>
      {open&&<div style={{padding:"0 14px 14px"}}>
        <div style={{display:"flex",gap:8,marginBottom:12,background:"rgba(255,255,255,0.04)",padding:10,borderRadius:10}}>
          <div style={{flex:1}}><div style={{fontSize:11,color:"rgba(255,255,255,0.4)",marginBottom:4}}>مواصلات/يوم</div><NumInput value={workDays.transportExpected} onChange={v=>onChange({...workDays,transportExpected:v})}/></div>
          <div style={{flex:1}}><div style={{fontSize:11,color:"rgba(255,255,255,0.4)",marginBottom:4}}>أكل/يوم</div><NumInput value={workDays.foodExpected} onChange={v=>onChange({...workDays,foodExpected:v})}/></div>
          <div style={{textAlign:"center",padding:"8px 4px"}}><div style={{fontSize:10,color:"rgba(255,255,255,0.3)"}}>المجموع</div><div style={{fontSize:14,fontWeight:700,color:"#FFE66D"}}>{fmt(avgExp)} ج</div></div>
        </div>
        <div style={{display:"grid",gap:6}}>
          {workDays.days.map((d,idx)=>(
            <div key={d.id} style={{display:"flex",alignItems:"center",gap:8,background:d.isHoliday?"rgba(255,255,255,0.02)":"rgba(255,255,255,0.04)",borderRadius:9,padding:"7px 10px",border:`1px solid ${d.amount?"rgba(78,205,196,0.15)":"rgba(255,255,255,0.05)"}`,opacity:d.isHoliday&&!d.amount&&!d.note?0.5:1}}>
              <div style={{minWidth:26,textAlign:"center",fontSize:12,color:"rgba(255,255,255,0.5)"}}>{d.day}</div>
              <div style={{fontSize:11,minWidth:50,color:d.isHoliday?"rgba(255,230,109,0.6)":"rgba(255,255,255,0.5)"}}>{d.dayName}</div>
              <div style={{flex:1}}><NumInput value={d.amount} onChange={v=>updateDay(idx,"amount",v)} placeholder={d.isHoliday?"إجازة":fmt(avgExp)} style={{fontSize:12}}/></div>
              <div style={{flex:1.5}}><TxtInput value={d.note} onChange={v=>updateDay(idx,"note",v)} placeholder="ملاحظة" style={{fontSize:12}}/></div>
            </div>
          ))}
        </div>
      </div>}
    </div>
  );
}

// ── Summary ───────────────────────────────────────────────────────────────────
function Summary({data}) {
  const grpExp=data.groups.reduce((s,g)=>s+groupExpected(g),0);
  const grpAct=data.groups.reduce((s,g)=>s+groupActual(g),0);
  const wrkAct=data.workDays.days.reduce((s,d)=>s+(parseFloat(d.amount)||0),0);
  const avgExp=(parseFloat(data.workDays.transportExpected)||0)+(parseFloat(data.workDays.foodExpected)||0);
  const wrkExp=avgExp*5*4;
  const totalExp=grpExp+wrkExp;
  const totalAct=grpAct+wrkAct;
  const diff=totalExp-totalAct;
  const pct=totalExp>0?(totalAct/totalExp)*100:0;
  return (
    <div style={{background:"rgba(255,255,255,0.05)",borderRadius:18,padding:18,border:"1px solid rgba(255,255,255,0.1)",marginBottom:16}}>
      <div style={{fontSize:12,color:"rgba(255,255,255,0.4)",marginBottom:14,letterSpacing:1}}>ملخص الشهر</div>
      <div style={{display:"flex",justifyContent:"space-between",marginBottom:14}}>
        <div><div style={{fontSize:11,color:"rgba(255,255,255,0.4)"}}>المتوقع</div><div style={{fontSize:22,fontWeight:700}}>{fmt(totalExp)} <span style={{fontSize:11}}>ج</span></div></div>
        <div style={{textAlign:"center"}}><div style={{fontSize:11,color:"rgba(255,255,255,0.4)"}}>الفعلي</div><div style={{fontSize:22,fontWeight:700,color:pct>100?"#FF6B6B":pct>80?"#FFE66D":"#4ECDC4"}}>{fmt(totalAct)} <span style={{fontSize:11}}>ج</span></div></div>
        <div style={{textAlign:"left"}}><div style={{fontSize:11,color:"rgba(255,255,255,0.4)"}}>{diff>=0?"وفرت":"زيادة"}</div><div style={{fontSize:22,fontWeight:700,color:diff>=0?"#4ECDC4":"#FF6B6B"}}>{fmt(Math.abs(diff))} <span style={{fontSize:11}}>ج</span></div></div>
      </div>
      <div style={{height:8,background:"rgba(255,255,255,0.08)",borderRadius:4,overflow:"hidden"}}>
        <div style={{height:"100%",width:`${Math.min(pct,100)}%`,borderRadius:4,transition:"width 0.5s",background:pct>100?"#FF6B6B":pct>80?"linear-gradient(90deg,#FFE66D,#ff9f00)":"linear-gradient(90deg,#4ECDC4,#44b3aa)"}}/>
      </div>
      <div style={{fontSize:11,color:"rgba(255,255,255,0.3)",marginTop:6,textAlign:"center"}}>{pct.toFixed(1)}% من المتوقع</div>
      <div style={{display:"flex",justifyContent:"space-between",marginTop:10,fontSize:11,color:"rgba(255,255,255,0.35)"}}>
        <span>المجموعات: {fmt(grpAct)} ج</span>
        <span>أيام الشغل: {fmt(wrkAct)} ج</span>
      </div>
    </div>
  );
}

// ── BudgetModePanel ───────────────────────────────────────────────────────────
function BudgetModePanel({data,onTotalChange}) {
  const total=parseFloat(data.totalBudget)||0;
  const sharesSum=data.groups.reduce((s,g)=>s+(parseFloat(g.budgetShare)||0),0);
  const remaining=total-sharesSum;
  return (
    <div style={{background:"rgba(255,230,109,0.06)",border:"1px solid rgba(255,230,109,0.15)",borderRadius:16,padding:16,marginBottom:14}}>
      <div style={{fontSize:12,color:"rgba(255,230,109,0.7)",marginBottom:10}}>💰 توزيع الميزانية الإجمالية</div>
      <div style={{marginBottom:12}}><div style={{fontSize:11,color:"rgba(255,255,255,0.4)",marginBottom:4}}>الميزانية الإجمالية (ج)</div><NumInput value={data.totalBudget} onChange={onTotalChange} placeholder="مثال: 13000" style={{fontSize:16,fontWeight:700}}/></div>
      {total>0&&<div style={{display:"flex",justifyContent:"space-between",fontSize:12}}>
        <span style={{color:"rgba(255,255,255,0.5)"}}>وُزِّع: {fmt(sharesSum)} ج</span>
        <span style={{color:remaining<0?"#FF6B6B":remaining===0?"#4ECDC4":"#FFE66D"}}>{remaining>=0?"متبقي":"زيادة"}: {fmt(Math.abs(remaining))} ج</span>
      </div>}
    </div>
  );
}

// ── Template Page ─────────────────────────────────────────────────────────────
function TemplatePage({onClose,showToast}) {
  const [groups,setGroups]=useState(()=>{ const t=loadTemplate(); return t?t.groups:DEFAULT_GROUPS.map(g=>({...g,id:uid(),items:g.items.map(it=>({...it,id:uid()}))})); });
  const [cfg,setCfg]=useState(()=>{ const t=loadTemplate(); return t?t.workDaysCfg:DEFAULT_WORK_CFG; });
  function save(){ saveTemplate(groups,cfg); showToast("✅ الـ Template اتحفظ"); onClose(); }
  function moveGroup(idx,dir){ const g=[...groups]; const swap=idx+dir; if(swap<0||swap>=g.length)return; [g[idx],g[swap]]=[g[swap],g[idx]]; setGroups(g); }
  function updateGroup(idx,updated){ setGroups(g=>g.map((x,i)=>i===idx?updated:x)); }
  function deleteGroup(idx){ setGroups(g=>g.filter((_,i)=>i!==idx)); }
  function addGroup(){ setGroups(g=>[...g,{id:uid(),name:"مجموعة جديدة",icon:"📌",budgetShare:"",items:[makeItem()]}]); }
  return (
    <div style={{padding:"0 0 20px"}}>
      <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:16}}>
        <button onClick={onClose} style={{background:"rgba(255,255,255,0.08)",border:"1px solid rgba(255,255,255,0.15)",borderRadius:10,color:"#fff",cursor:"pointer",padding:"6px 12px",fontSize:13,fontFamily:"inherit"}}>← رجوع</button>
        <div style={{flex:1,fontSize:15,fontWeight:700}}>✏️ Template الشهور الجديدة</div>
        <button onClick={save} style={{background:"rgba(78,205,196,0.2)",border:"1px solid rgba(78,205,196,0.4)",borderRadius:10,color:"#4ECDC4",cursor:"pointer",padding:"6px 12px",fontSize:13,fontFamily:"inherit",fontWeight:700}}>حفظ</button>
      </div>
      <div style={{background:"rgba(255,230,109,0.06)",border:"1px solid rgba(255,230,109,0.15)",borderRadius:12,padding:12,marginBottom:14,fontSize:12,color:"rgba(255,230,109,0.8)"}}>
        ⚡ أي تغيير هنا هيأثر على الشهور الجديدة بس — الشهور القديمة مش هتتأثر.
      </div>
      <div style={{background:"rgba(255,255,255,0.04)",borderRadius:12,padding:12,marginBottom:14,border:"1px solid rgba(255,255,255,0.07)"}}>
        <div style={{fontSize:12,color:"rgba(255,255,255,0.4)",marginBottom:10}}>إعدادات أيام الشغل</div>
        <div style={{display:"flex",gap:8}}>
          <div style={{flex:1}}><div style={{fontSize:11,color:"rgba(255,255,255,0.4)",marginBottom:4}}>مواصلات/يوم</div><NumInput value={cfg.transportExpected} onChange={v=>setCfg(c=>({...c,transportExpected:v}))}/></div>
          <div style={{flex:1}}><div style={{fontSize:11,color:"rgba(255,255,255,0.4)",marginBottom:4}}>أكل/يوم</div><NumInput value={cfg.foodExpected} onChange={v=>setCfg(c=>({...c,foodExpected:v}))}/></div>
        </div>
      </div>
      {groups.map((g,idx)=>(
        <GroupCard key={g.id} group={g} mode="plan" budgetShare={g.budgetShare} isFirst={idx===0} isLast={idx===groups.length-1}
          onMoveUp={()=>moveGroup(idx,-1)} onMoveDown={()=>moveGroup(idx,1)}
          onChange={updated=>updateGroup(idx,updated)} onDelete={()=>deleteGroup(idx)}
          onBudgetShareChange={()=>{}}/>
      ))}
      <button onClick={addGroup} style={{width:"100%",padding:12,borderRadius:12,marginTop:4,background:"rgba(108,92,231,0.1)",border:"1px dashed rgba(108,92,231,0.3)",color:"rgba(162,155,254,0.8)",cursor:"pointer",fontSize:13,fontFamily:"inherit"}}>+ إضافة مجموعة</button>
    </div>
  );
}

// ── Debts Page ────────────────────────────────────────────────────────────────
function DebtsPage({onClose}) {
  const [debts,setDebts]=useState(loadDebts);
  const [form,setForm]=useState({type:"علي",name:"",amount:"",note:"",date:new Date().toISOString().split("T")[0]});
  const [showForm,setShowForm]=useState(false);
  function save(d){ saveDebts(d); }
  function addDebt(){
    if(!form.name||!form.amount)return;
    const d=[{id:uid(),...form,done:false},...debts];
    setDebts(d); save(d); setForm({type:"علي",name:"",amount:"",note:"",date:new Date().toISOString().split("T")[0]}); setShowForm(false);
  }
  function toggleDone(id){ const d=debts.map(x=>x.id===id?{...x,done:!x.done}:x); setDebts(d); save(d); }
  function deleteDebt(id){ const d=debts.filter(x=>x.id!==id); setDebts(d); save(d); }
  const myDebts=debts.filter(d=>d.type==="علي"&&!d.done);
  const theirDebts=debts.filter(d=>d.type==="عندي"&&!d.done);
  const doneDebts=debts.filter(d=>d.done);
  const totalOwed=myDebts.reduce((s,d)=>s+(parseFloat(d.amount)||0),0);
  const totalDue=theirDebts.reduce((s,d)=>s+(parseFloat(d.amount)||0),0);
  return (
    <div style={{padding:"0 0 20px"}}>
      <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:16}}>
        <button onClick={onClose} style={{background:"rgba(255,255,255,0.08)",border:"1px solid rgba(255,255,255,0.15)",borderRadius:10,color:"#fff",cursor:"pointer",padding:"6px 12px",fontSize:13,fontFamily:"inherit"}}>← رجوع</button>
        <div style={{flex:1,fontSize:15,fontWeight:700}}>💸 دفتر الديون</div>
        <button onClick={()=>setShowForm(s=>!s)} style={{background:"rgba(108,92,231,0.2)",border:"1px solid rgba(108,92,231,0.4)",borderRadius:10,color:"#a29bfe",cursor:"pointer",padding:"6px 12px",fontSize:13,fontFamily:"inherit",fontWeight:700}}>+ جديد</button>
      </div>
      {/* summary */}
      <div style={{display:"flex",gap:8,marginBottom:14}}>
        <div style={{flex:1,background:"rgba(255,107,107,0.1)",border:"1px solid rgba(255,107,107,0.2)",borderRadius:12,padding:12,textAlign:"center"}}>
          <div style={{fontSize:11,color:"rgba(255,107,107,0.7)",marginBottom:4}}>أنا مدين</div>
          <div style={{fontSize:18,fontWeight:700,color:"#FF6B6B"}}>{fmt(totalOwed)} ج</div>
        </div>
        <div style={{flex:1,background:"rgba(78,205,196,0.1)",border:"1px solid rgba(78,205,196,0.2)",borderRadius:12,padding:12,textAlign:"center"}}>
          <div style={{fontSize:11,color:"rgba(78,205,196,0.7)",marginBottom:4}}>مدينلي</div>
          <div style={{fontSize:18,fontWeight:700,color:"#4ECDC4"}}>{fmt(totalDue)} ج</div>
        </div>
      </div>
      {/* form */}
      {showForm&&<div style={{background:"rgba(255,255,255,0.05)",border:"1px solid rgba(255,255,255,0.1)",borderRadius:14,padding:14,marginBottom:14}}>
        <div style={{display:"flex",gap:8,marginBottom:10}}>
          {["علي","عندي"].map(t=><button key={t} onClick={()=>setForm(f=>({...f,type:t}))} style={{flex:1,padding:"8px",borderRadius:10,cursor:"pointer",fontFamily:"inherit",fontSize:13,fontWeight:form.type===t?700:400,background:form.type===t?(t==="علي"?"rgba(255,107,107,0.2)":"rgba(78,205,196,0.2)"):"rgba(255,255,255,0.05)",border:`1px solid ${form.type===t?(t==="علي"?"rgba(255,107,107,0.4)":"rgba(78,205,196,0.4)"):"rgba(255,255,255,0.1)"}`,color:form.type===t?(t==="علي"?"#FF6B6B":"#4ECDC4"):"rgba(255,255,255,0.5)"}}>
            {t==="علي"?"💸 علي":"💰 عندي"}
          </button>)}
        </div>
        <div style={{display:"flex",gap:8,marginBottom:8}}>
          <TxtInput value={form.name} onChange={v=>setForm(f=>({...f,name:v}))} placeholder="اسم الشخص"/>
          <NumInput value={form.amount} onChange={v=>setForm(f=>({...f,amount:v}))} placeholder="المبلغ" style={{width:100}}/>
        </div>
        <TxtInput value={form.note} onChange={v=>setForm(f=>({...f,note:v}))} placeholder="سبب أو ملاحظة"/>
        <button onClick={addDebt} style={{width:"100%",marginTop:10,padding:"10px",borderRadius:10,background:"rgba(108,92,231,0.3)",border:"1px solid rgba(108,92,231,0.5)",color:"#fff",cursor:"pointer",fontFamily:"inherit",fontSize:14,fontWeight:700}}>إضافة</button>
      </div>}
      {/* my debts */}
      {myDebts.length>0&&<><div style={{fontSize:12,color:"rgba(255,107,107,0.7)",marginBottom:8}}>💸 أنا مدين</div>
      {myDebts.map(d=><DebtItem key={d.id} debt={d} onToggle={()=>toggleDone(d.id)} onDelete={()=>deleteDebt(d.id)}/>)}</>}
      {/* their debts */}
      {theirDebts.length>0&&<><div style={{fontSize:12,color:"rgba(78,205,196,0.7)",marginBottom:8,marginTop:12}}>💰 مدينلي</div>
      {theirDebts.map(d=><DebtItem key={d.id} debt={d} onToggle={()=>toggleDone(d.id)} onDelete={()=>deleteDebt(d.id)}/>)}</>}
      {/* done */}
      {doneDebts.length>0&&<><div style={{fontSize:12,color:"rgba(255,255,255,0.3)",marginBottom:8,marginTop:12}}>✅ اتسدت</div>
      {doneDebts.map(d=><DebtItem key={d.id} debt={d} onToggle={()=>toggleDone(d.id)} onDelete={()=>deleteDebt(d.id)} done/>)}</>}
      {debts.length===0&&<div style={{textAlign:"center",padding:"40px 0",color:"rgba(255,255,255,0.3)",fontSize:14}}>🎉 مفيش ديون!</div>}
    </div>
  );
}

function DebtItem({debt,onToggle,onDelete,done=false}) {
  return (
    <div style={{background:done?"rgba(255,255,255,0.02)":"rgba(255,255,255,0.05)",border:`1px solid ${debt.type==="علي"?"rgba(255,107,107,0.2)":"rgba(78,205,196,0.2)"}`,borderRadius:12,padding:"10px 12px",marginBottom:8,opacity:done?0.5:1}}>
      <div style={{display:"flex",alignItems:"center",gap:10}}>
        <button onClick={onToggle} style={{width:22,height:22,borderRadius:5,flexShrink:0,cursor:"pointer",background:done?"#4ECDC4":"transparent",border:`2px solid ${done?"#4ECDC4":"rgba(255,255,255,0.25)"}`,display:"flex",alignItems:"center",justifyContent:"center"}}>
          {done&&<span style={{color:"#000",fontSize:11,fontWeight:900}}>✓</span>}
        </button>
        <div style={{flex:1}}>
          <div style={{fontSize:14,fontWeight:600}}>{debt.name}</div>
          {debt.note&&<div style={{fontSize:11,color:"rgba(255,255,255,0.4)",marginTop:2}}>{debt.note}</div>}
        </div>
        <div style={{textAlign:"left"}}>
          <div style={{fontSize:15,fontWeight:700,color:debt.type==="علي"?"#FF6B6B":"#4ECDC4"}}>{fmt(debt.amount)} ج</div>
        </div>
        <button onClick={onDelete} style={{background:"rgba(255,107,107,0.15)",border:"none",borderRadius:6,color:"#FF6B6B",cursor:"pointer",padding:"3px 7px",fontSize:12}}>✕</button>
      </div>
    </div>
  );
}

// ── Analytics Page ────────────────────────────────────────────────────────────
function AnalyticsPage({onClose}) {
  const now=new Date();
  const [selectedYear,setSelectedYear]=useState(now.getFullYear());
  const months=Array.from({length:12},(_,i)=>{
    const d=loadStore(selectedYear,i);
    if(!d)return{month:i,hasData:false,expected:0,actual:0};
    const grpExp=d.groups.reduce((s,g)=>s+groupExpected(g),0);
    const grpAct=d.groups.reduce((s,g)=>s+groupActual(g),0);
    const wrkAct=d.workDays.days.reduce((s,day)=>s+(parseFloat(day.amount)||0),0);
    const avgExp=(parseFloat(d.workDays.transportExpected)||0)+(parseFloat(d.workDays.foodExpected)||0);
    const wrkExp=avgExp*5*4;
    return{month:i,hasData:true,expected:grpExp+wrkExp,actual:grpAct+wrkAct};
  });
  let cumulative=0;
  const monthsWithCum=months.map(m=>{if(m.hasData)cumulative+=(m.expected-m.actual);return{...m,cumulative};});
  const quarters=[{label:"Q1 (يناير-مارس)",months:[0,1,2]},{label:"Q2 (أبريل-يونيو)",months:[3,4,5]},{label:"Q3 (يوليو-سبتمبر)",months:[6,7,8]},{label:"Q4 (أكتوبر-ديسمبر)",months:[9,10,11]}];
  const maxVal=Math.max(...months.map(m=>Math.max(m.expected,m.actual)),1);
  const lastCum=monthsWithCum.filter(m=>m.hasData).slice(-1)[0];
  const bal=lastCum?lastCum.cumulative:0;
  return (
    <div style={{padding:"0 0 20px"}}>
      <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:16}}>
        <button onClick={onClose} style={{background:"rgba(255,255,255,0.08)",border:"1px solid rgba(255,255,255,0.15)",borderRadius:10,color:"#fff",cursor:"pointer",padding:"6px 12px",fontSize:13,fontFamily:"inherit"}}>← رجوع</button>
        <div style={{flex:1,fontSize:15,fontWeight:700}}>📊 التحليل السنوي</div>
      </div>
      <div style={{display:"flex",alignItems:"center",justifyContent:"center",gap:16,marginBottom:16}}>
        <button onClick={()=>setSelectedYear(y=>y-1)} style={navBtnStyle}>‹</button>
        <span style={{fontSize:18,fontWeight:700}}>{selectedYear}</span>
        <button onClick={()=>setSelectedYear(y=>y+1)} style={navBtnStyle}>›</button>
      </div>
      <div style={{background:"rgba(255,255,255,0.05)",borderRadius:16,padding:16,marginBottom:14,border:"1px solid rgba(255,255,255,0.08)"}}>
        <div style={{fontSize:12,color:"rgba(255,255,255,0.4)",marginBottom:8}}>الرصيد التراكمي</div>
        <div style={{fontSize:28,fontWeight:800,color:bal>=0?"#4ECDC4":"#FF6B6B"}}>{bal>=0?"+":""}{fmt(bal)} ج</div>
        <div style={{fontSize:12,color:"rgba(255,255,255,0.4)",marginTop:4}}>{bal>=0?"✅ أنت في المنطقة الآمنة":`⚠️ محتاج توفر ${fmt(Math.abs(bal))} ج لتعويض الخسارة`}</div>
      </div>
      <div style={{background:"rgba(255,255,255,0.04)",borderRadius:16,padding:16,marginBottom:14,border:"1px solid rgba(255,255,255,0.07)"}}>
        <div style={{fontSize:12,color:"rgba(255,255,255,0.4)",marginBottom:12}}>متوقع vs فعلي</div>
        <div style={{display:"flex",alignItems:"flex-end",gap:4,height:120,marginBottom:8}}>
          {months.map((m,i)=>{
            const expH=m.expected>0?(m.expected/maxVal)*100:0;
            const actH=m.actual>0?(m.actual/maxVal)*100:0;
            const over=m.actual>m.expected&&m.hasData;
            return <div key={i} style={{flex:1,display:"flex",flexDirection:"column",alignItems:"center",gap:2,height:"100%",justifyContent:"flex-end"}}>
              <div style={{width:"100%",display:"flex",gap:1,alignItems:"flex-end",height:"100%"}}>
                <div style={{flex:1,background:"rgba(108,92,231,0.5)",borderRadius:"3px 3px 0 0",height:`${expH}%`,minHeight:m.hasData?2:0}}/>
                <div style={{flex:1,background:over?"#FF6B6B":"#4ECDC4",borderRadius:"3px 3px 0 0",height:`${actH}%`,minHeight:m.hasData?2:0}}/>
              </div>
            </div>;
          })}
        </div>
        <div style={{display:"flex",gap:4}}>
          {MONTHS_AR.map((m,i)=><div key={i} style={{flex:1,textAlign:"center",fontSize:9,color:"rgba(255,255,255,0.3)",minWidth:20}}>{m.slice(0,3)}</div>)}
        </div>
        <div style={{display:"flex",gap:12,marginTop:10,fontSize:11}}>
          <span style={{color:"rgba(108,92,231,0.8)"}}>■ متوقع</span>
          <span style={{color:"#4ECDC4"}}>■ فعلي (ضمن)</span>
          <span style={{color:"#FF6B6B"}}>■ فعلي (زيادة)</span>
        </div>
      </div>
      {quarters.map((q,qi)=>{
        const qMonths=q.months.map(i=>monthsWithCum[i]);
        const qExp=qMonths.reduce((s,m)=>s+m.expected,0);
        const qAct=qMonths.reduce((s,m)=>s+m.actual,0);
        const qDiff=qExp-qAct;
        const hasAny=qMonths.some(m=>m.hasData);
        return <div key={qi} style={{background:"rgba(255,255,255,0.04)",borderRadius:14,padding:14,marginBottom:10,border:"1px solid rgba(255,255,255,0.07)"}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10}}>
            <span style={{fontSize:13,fontWeight:700}}>{q.label}</span>
            {hasAny&&<span style={{fontSize:13,fontWeight:700,color:qDiff>=0?"#4ECDC4":"#FF6B6B"}}>{qDiff>=0?"+":""}{fmt(qDiff)} ج</span>}
          </div>
          <div style={{display:"flex",gap:8}}>
            {qMonths.map((m,i)=>{
              const diff=m.expected-m.actual;
              return <div key={i} style={{flex:1,background:"rgba(255,255,255,0.04)",borderRadius:10,padding:"8px 6px",textAlign:"center",border:`1px solid ${!m.hasData?"rgba(255,255,255,0.05)":diff>=0?"rgba(78,205,196,0.2)":"rgba(255,107,107,0.2)"}`}}>
                <div style={{fontSize:11,color:"rgba(255,255,255,0.5)",marginBottom:4}}>{MONTHS_AR[m.month].slice(0,3)}</div>
                {m.hasData?<><div style={{fontSize:11,color:"rgba(255,255,255,0.6)"}}>{fmt(m.actual)}</div><div style={{fontSize:10,color:diff>=0?"#4ECDC4":"#FF6B6B",marginTop:2}}>{diff>=0?"+":""}{fmt(diff)}</div></>:<div style={{fontSize:10,color:"rgba(255,255,255,0.2)"}}>—</div>}
              </div>;
            })}
          </div>
        </div>;
      })}
    </div>
  );
}

const navBtnStyle={background:"rgba(255,255,255,0.06)",border:"1px solid rgba(255,255,255,0.1)",borderRadius:10,color:"#fff",cursor:"pointer",fontSize:20,width:34,height:34,display:"flex",alignItems:"center",justifyContent:"center"};

// ── Main ──────────────────────────────────────────────────────────────────────
export default function App() {
  useState(rescueOldKey);
  const [skipped,setSkipped]=useState(false);
  const [,refresh]=useState(0);
  useEffect(()=>{
    navigator.storage?.persist?.().catch(()=>{});
    if(getCfg())syncNow();
    const wake=()=>{if(getCfg())syncNow();};
    const other=e=>{if(e.key&&isSyncKey(e.key))announce([e.key]);};
    document.addEventListener("visibilitychange",wake);window.addEventListener("online",wake);window.addEventListener("storage",other);
    return()=>{document.removeEventListener("visibilitychange",wake);window.removeEventListener("online",wake);window.removeEventListener("storage",other);};
  },[]);
  // No key on this browser = first run, or the browser wiped its data. Never show a default month silently.
  if(SYNC_URL&&!(getCfg()&&keySaved())&&!skipped) return <PageWrapper theme={localStorage.getItem("mo_budget_theme")||"dark"}>
    <h1 style={{textAlign:"center",fontSize:22,margin:"30px 0 20px"}}>ميزانية Mo</h1>
    <KeyGate onDone={()=>refresh(x=>x+1)}/>
    <button onClick={()=>setSkipped(true)} style={{...smallBtn,display:"block",margin:"0 auto"}}>كمّل من غير حفظ على Google</button>
  </PageWrapper>;
  return <><MoBudget/><ConflictDialog/></>;
}

function MoBudget() {
  const now=new Date();
  const [year,setYear]=useState(now.getFullYear());
  const [month,setMonth]=useState(now.getMonth());
  const [data,setData]=useState(()=>{const s=loadStore(now.getFullYear(),now.getMonth()); return s||makeMonthData(now.getFullYear(),now.getMonth());});
  const [tab,setTab]=useState("groups");
  const [page,setPage]=useState("main"); // main | analytics | template | debts
  const [toast,setToast]=useState(null);
  const [confirm,setConfirm]=useState(null);
  const [theme,setTheme]=useState(()=>localStorage.getItem("mo_budget_theme")||"dark");

  // Only real edits are saved: a generated default month is never written or uploaded by itself.
  const savedRef=useRef(data);
  const dataRef=useRef(data); dataRef.current=data;
  const [rev,setRev]=useState(0);
  function show(d){savedRef.current=d;setData(d);}
  useEffect(()=>{if(data===savedRef.current)return;savedRef.current=data;saveStore(data);},[data]);
  useEffect(()=>{
    const f=e=>{const d=dataRef.current;if(e.detail.includes(monthKey(d.year,d.month))){const s=loadStore(d.year,d.month);if(s)show(s);}setRev(x=>x+1);};
    window.addEventListener("mo-data",f);return()=>window.removeEventListener("mo-data",f);
  },[]);
  useEffect(()=>{localStorage.setItem("mo_budget_theme",theme);},[theme]);
  function toggleTheme(){setTheme(t=>t==="dark"?"light":"dark");}
  function showToast(msg){setToast(msg);setTimeout(()=>setToast(null),2400);}

  function setMode(m){setData(d=>({...d,mode:m}));}
  function updateGroup(idx,updated){setData(d=>({...d,groups:d.groups.map((g,i)=>i===idx?updated:g)}));}
  function deleteGroup(idx){setData(d=>({...d,groups:d.groups.filter((_,i)=>i!==idx)}));showToast("🗑️ اتحذفت");}
  function addGroup(){setData(d=>({...d,groups:[...d.groups,{id:uid(),name:"مجموعة جديدة",icon:"📌",budgetShare:"",items:[makeItem()]}]}));}
  function moveGroup(idx,dir){setData(d=>{const g=[...d.groups];const sw=idx+dir;if(sw<0||sw>=g.length)return d;[g[idx],g[sw]]=[g[sw],g[idx]];return{...d,groups:g};});}

  function prevMonth(){const d=new Date(year,month-1,1);setYear(d.getFullYear());setMonth(d.getMonth());}
  function nextMonth(){const d=new Date(year,month+1,1);setYear(d.getFullYear());setMonth(d.getMonth());}
  function loadMonth(){const s=loadStore(year,month);if(s){show(s);showToast("✅ اتحمل");}else{show(makeMonthData(year,month));showToast("🆕 شهر جديد");}}

  function confirmNewMonth(){
    // backup current data first
    const backupKey=`mo_budget_backup_${data.year}_${data.month}`;
    localStorage.setItem(backupKey,JSON.stringify(data));
    const fresh=makeMonthData(data.year,data.month);show(fresh);saveStore(fresh,true);
    showToast("✅ شهر جديد — النسخة القديمة اتحفظت");
    setConfirm(null);
  }

  function exportData(){
    const name=`mo-budget-${MONTHS_AR[data.month]}-${data.year}.json`;
    const blob=new Blob([JSON.stringify(data,null,2)],{type:"application/json"});
    const url=URL.createObjectURL(blob);
    const a=document.createElement("a");a.href=url;a.download=name;a.click();
    URL.revokeObjectURL(url);showToast(`📤 اتحمل ${name}`);
  }
  function importData(e){
    const file=e.target.files[0];if(!file)return;
    const r=new FileReader();
    r.onload=ev=>{try{const p=JSON.parse(ev.target.result);if(!p.groups||!p.workDays)throw 0;show(p);setYear(p.year);setMonth(p.month);saveStore(p,true);setPage("main");showToast("📥 اتحملت ✅");}catch{showToast("❌ file غلط");}};
    r.readAsText(file);e.target.value="";
  }

  if(page==="analytics") return <PageWrapper theme={theme} toggleTheme={toggleTheme} toast={toast}><AnalyticsPage onClose={()=>setPage("main")}/></PageWrapper>;
  if(page==="template") return <PageWrapper theme={theme} toggleTheme={toggleTheme} toast={toast}><TemplatePage onClose={()=>setPage("main")} showToast={showToast}/></PageWrapper>;
  if(page==="sync") return <PageWrapper theme={theme} toggleTheme={toggleTheme} toast={toast}><SyncPage onClose={()=>setPage("main")} showToast={showToast} onExport={exportData} onImport={importData}/></PageWrapper>;
  if(page==="debts") return <PageWrapper theme={theme} toggleTheme={toggleTheme} toast={toast}><DebtsPage key={rev} onClose={()=>setPage("main")}/></PageWrapper>;

  return (
    <PageWrapper theme={theme} toggleTheme={toggleTheme} toast={toast}>
      {confirm&&<ConfirmDialog message={confirm.message} onConfirm={confirm.onConfirm} onCancel={()=>setConfirm(null)}/>}

      {/* Header */}
      <div style={{textAlign:"center",marginBottom:18,position:"relative"}}>
        <button onClick={toggleTheme} style={{position:"absolute",left:0,top:0,background:"rgba(255,255,255,0.06)",border:"1px solid rgba(255,255,255,0.12)",borderRadius:10,color:"#fff",cursor:"pointer",fontSize:18,width:36,height:36,display:"flex",alignItems:"center",justifyContent:"center"}}>{theme==="dark"?"☀️":"🌙"}</button>
        <div style={{fontSize:11,letterSpacing:3,color:"rgba(255,255,255,0.3)",marginBottom:4}}>BUDGET TRACKER</div>
        <h1 style={{margin:0,fontSize:22,fontWeight:800,background:"linear-gradient(90deg,#fff 60%,rgba(108,92,231,0.8))",WebkitBackgroundClip:"text",WebkitTextFillColor:"transparent"}}>ميزانية Mo</h1>
      </div>

      {/* Quick nav icons */}
      <div style={{display:"flex",gap:8,marginBottom:16,justifyContent:"center"}}>
        {[["📊","analytics"],["✏️","template"],["💸","debts"],["☁️","sync"]].map(([icon,p])=>(
          <button key={p} onClick={()=>setPage(p)} style={{padding:"8px 16px",borderRadius:12,background:"rgba(255,255,255,0.05)",border:"1px solid rgba(255,255,255,0.1)",color:"rgba(255,255,255,0.7)",cursor:"pointer",fontSize:13,fontFamily:"inherit"}}>{icon}</button>
        ))}
      </div>

      <SyncLine onClick={()=>setPage("sync")}/>

      {/* Mode toggle */}
      <div style={{display:"flex",background:"rgba(255,255,255,0.05)",borderRadius:14,padding:4,marginBottom:16,border:"1px solid rgba(255,255,255,0.08)"}}>
        {[["plan","📋 تخطيط البنود"],["budget","💰 توزيع الميزانية"]].map(([m,label])=>(
          <button key={m} onClick={()=>setMode(m)} style={{flex:1,padding:"9px 0",borderRadius:11,fontSize:12,cursor:"pointer",fontFamily:"inherit",fontWeight:600,background:data.mode===m?"rgba(108,92,231,0.35)":"transparent",border:data.mode===m?"1px solid rgba(108,92,231,0.5)":"1px solid transparent",color:data.mode===m?"#fff":"rgba(255,255,255,0.45)",transition:"all 0.2s"}}>{label}</button>
        ))}
      </div>

      {/* Month nav */}
      <div style={{display:"flex",alignItems:"center",justifyContent:"center",gap:12,marginBottom:16}}>
        <button onClick={nextMonth} style={navBtnStyle}>›</button>
        <div style={{textAlign:"center"}}>
          <div style={{fontSize:16,fontWeight:700}}>{MONTHS_AR[month]} {year}</div>
          {(data.year!==year||data.month!==month)&&<button onClick={loadMonth} style={{background:"rgba(108,92,231,0.2)",border:"1px solid rgba(108,92,231,0.4)",borderRadius:8,color:"#a29bfe",fontSize:11,padding:"2px 10px",cursor:"pointer",marginTop:4,fontFamily:"inherit"}}>تحميل هذا الشهر</button>}
        </div>
        <button onClick={prevMonth} style={navBtnStyle}>‹</button>
      </div>

      <Summary data={data}/>

      {data.mode==="budget"&&<BudgetModePanel data={data} onTotalChange={v=>setData(d=>({...d,totalBudget:v}))}/>}

      {/* Tabs */}
      <div style={{display:"flex",gap:8,marginBottom:14}}>
        {[["groups","📋 المجموعات"],["days","🗓️ الأيام"]].map(([k,l])=>(
          <button key={k} onClick={()=>setTab(k)} style={{flex:1,padding:"9px 0",borderRadius:12,fontSize:12,cursor:"pointer",fontFamily:"inherit",background:tab===k?"rgba(255,255,255,0.1)":"rgba(255,255,255,0.04)",border:tab===k?"1px solid rgba(255,255,255,0.2)":"1px solid rgba(255,255,255,0.07)",color:tab===k?"#fff":"rgba(255,255,255,0.45)",fontWeight:tab===k?700:400}}>{l}</button>
        ))}
        <button onClick={()=>setConfirm({message:"هتمسح بيانات الشهر الحالي وتبدأ من الأول. عايز تكمل؟",onConfirm:confirmNewMonth})} style={{padding:"9px 14px",borderRadius:12,fontSize:11,cursor:"pointer",fontFamily:"inherit",background:"rgba(255,230,109,0.08)",border:"1px solid rgba(255,230,109,0.2)",color:"rgba(255,230,109,0.7)"}}>🔄 جديد</button>
      </div>

      {tab==="groups"&&<>
        {data.groups.map((g,idx)=>(
          <GroupCard key={g.id} group={g} mode={data.mode} budgetShare={g.budgetShare} isFirst={idx===0} isLast={idx===data.groups.length-1}
            onMoveUp={()=>moveGroup(idx,-1)} onMoveDown={()=>moveGroup(idx,1)}
            onChange={updated=>updateGroup(idx,updated)} onDelete={()=>deleteGroup(idx)}
            onBudgetShareChange={v=>{const groups=data.groups.map((gg,i)=>i===idx?{...gg,budgetShare:v}:gg);setData(d=>({...d,groups}));}}/>
        ))}
        <button onClick={addGroup} style={{width:"100%",padding:12,borderRadius:12,marginTop:4,background:"rgba(108,92,231,0.1)",border:"1px dashed rgba(108,92,231,0.3)",color:"rgba(162,155,254,0.8)",cursor:"pointer",fontSize:13,fontFamily:"inherit"}}>+ إضافة مجموعة</button>
      </>}
      {tab==="days"&&<WorkDaysCard workDays={data.workDays} onChange={wd=>setData(d=>({...d,workDays:wd}))}/>}
    </PageWrapper>
  );
}

function PageWrapper({children,theme,toggleTheme,toast}) {
  return (
    <div style={{filter:theme==="light"?"invert(1) hue-rotate(180deg)":"none",minHeight:"100vh"}}>
    <div style={{minHeight:"100vh",direction:"rtl",background:"#0d0d14",fontFamily:"'Cairo','Segoe UI',sans-serif",color:"#fff"}}>
      <div style={{position:"fixed",top:"10%",right:"-5%",width:280,height:280,borderRadius:"50%",background:"radial-gradient(circle,rgba(108,92,231,0.12),transparent 70%)",pointerEvents:"none"}}/>
      <div style={{position:"fixed",bottom:"5%",left:"-5%",width:220,height:220,borderRadius:"50%",background:"radial-gradient(circle,rgba(78,205,196,0.08),transparent 70%)",pointerEvents:"none"}}/>
      <div style={{maxWidth:500,margin:"0 auto",padding:"20px 14px 100px",position:"relative",zIndex:1}}>
        {children}
      </div>
      {toast&&<OnScreen>{filter=><div style={{filter,position:"fixed",bottom:80,left:"50%",transform:"translateX(-50%)",background:"rgba(20,20,35,0.97)",border:"1px solid rgba(255,255,255,0.12)",borderRadius:12,padding:"10px 22px",fontSize:13,color:"#fff",boxShadow:"0 8px 32px rgba(0,0,0,0.5)",zIndex:200,whiteSpace:"nowrap"}}>{toast}</div>}</OnScreen>}
      <style>{`@import url('https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap');*{box-sizing:border-box;}input:focus{outline:1px solid rgba(108,92,231,0.4);}input[type=number]::-webkit-inner-spin-button{opacity:0.3;}`}</style>
    </div>
    </div>
  );
}
