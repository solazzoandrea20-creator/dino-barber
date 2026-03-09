import { useState, useEffect, useMemo, useCallback, memo, useRef } from 'react'

// ─── CONSTANTS ────────────────────────────────────────────────────────────────
// ⚠ ADMIN_EMAIL è l'unico dato in chiaro: la password è SOLO come hash SHA-256
//   in localStorage (chiave "dino:adminHash"). Non è mai salvata in testo.
//   Al primo avvio il sistema mostra un wizard per impostare la password.
const ADMIN_EMAIL = "dino@dinobarber.it";

const INIT_SERVICES = [
  { id:1, name:"Taglio Uomo", price:"€ 15,00", duration:35 },
];

const SHOP_PHONE = "3779501524";

// Calendar column headers (Mon-first, Italian standard)
const DAY_NAMES_SHORT = ["Lun","Mar","Mer","Gio","Ven","Sab","Dom"];
// Day abbreviation from Date.getDay() (0=Dom, 1=Lun, ..., 6=Sab)
const DOW_ABBR = ["Dom","Lun","Mar","Mer","Gio","Ven","Sab"];

const MONTH_NAMES = ["Gennaio","Febbraio","Marzo","Aprile","Maggio","Giugno",
                     "Luglio","Agosto","Settembre","Ottobre","Novembre","Dicembre"];

// ─── DATE UTILS (always local time, no UTC shift bug) ─────────────────────────
const localStr = (d) =>
  `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;

const todayStr  = () => localStr(new Date());
const nowMins   = () => { const n=new Date(); return n.getHours()*60+n.getMinutes(); };
const toMins    = (t) => { const [h,m]=t.split(":").map(Number); return h*60+m; };
const fromMins  = (m) => `${String(Math.floor(m/60)).padStart(2,"0")}:${String(m%60).padStart(2,"0")}`;
const addMins   = (t,m) => fromMins(toMins(t)+m);

const fmtShort  = (iso) => {
  const [y,mo,d]=iso.split("-");
  return `${d}/${mo}/${y}`;
};
const fmtMedium = (iso) => {
  const d=new Date(iso+"T12:00:00");
  return d.toLocaleDateString("it-IT",{weekday:"short",day:"numeric",month:"short"});
};
const fmtLong   = (iso) => {
  const d=new Date(iso+"T12:00:00");
  return d.toLocaleDateString("it-IT",{weekday:"long",day:"numeric",month:"long",year:"numeric"});
};
const getDayOfWeek = (iso) => new Date(iso+"T12:00:00").getDay();

// ─── SCHEDULE: slot grid by day of week ──────────────────────────────────────
// Returns array of time strings ("HH:MM") for a given date string
const buildSlots = (m1, m2) => { const s=[]; for(let m=m1; m<=m2; m+=35) s.push(fromMins(m)); return s; };

const AFTERNOON = buildSlots(15*60+30, 19*60+35); // 15:30 … 19:35

const getDaySlots = (dateStr) => {
  const dow = getDayOfWeek(dateStr);
  if(dow === 0) return []; // domenica chiuso
  if(dow === 6) return buildSlots(9*60+30, 12*60+25); // sabato  9:30 … 12:25
  if(dow === 2 || dow === 3) return [...buildSlots(11*60, 12*60+45), ...AFTERNOON]; // mar/mer 11:00…12:45 + pomeriggio
  return [...buildSlots(9*60+30, 13*60), ...AFTERNOON]; // lun/gio/ven 9:30…13:00 + pomeriggio
};

// Schedule description per-day (for UI hint)
const getScheduleHint = (dateStr) => {
  const dow = getDayOfWeek(dateStr);
  if(dow === 0) return "Domenica chiuso";
  if(dow === 6) return "Sab: 9:30 – 13:00";
  if(dow === 2 || dow === 3) return "Mar/Mer: 11:00–13:20 · 15:30–20:10";
  return "Lun/Gio/Ven: 9:30–13:35 · 15:30–20:10";
};

const getAvailableSlots = (date, serviceDuration, allAppts, blocked) => {
  const isToday  = date === todayStr();
  const now      = isToday ? nowMins() : 0;
  const dayAppts = allAppts.filter(a=>a.data===date);
  const grid     = getDaySlots(date);

  return grid.map(slot => {
    const slotM = toMins(slot);
    if(isToday && slotM <= now) return { time:slot, status:"past" };
    if(blocked.some(b=>b.data===date&&b.orario===slot)) return { time:slot, status:"blocked" };
    const overlap = dayAppts.some(a => {
      const aStart=toMins(a.orario), aEnd=aStart+(a.duration||35);
      return slotM < aEnd && slotM+serviceDuration > aStart;
    });
    if(overlap) return { time:slot, status:"taken" };
    return { time:slot, status:"free" };
  });
};

// Admin block grid
const canCancel = (data,orario) =>
  new Date(`${data}T${orario}:00`) - new Date() > 60*60*1000;

const validatePassword = (pw) => {
  if(pw.length<6)               return "Min. 6 caratteri";
  if(!/[A-Z]/.test(pw))         return "Serve almeno 1 lettera maiuscola";
  if(!/[0-9]/.test(pw))         return "Serve almeno 1 numero";
  if(!/[^A-Za-z0-9]/.test(pw))  return "Serve almeno 1 simbolo (es. !@#)";
  return null;
};

// ─── STYLES ───────────────────────────────────────────────────────────────────
const sf  = { fontFamily:"'Helvetica Neue',Helvetica,sans-serif" };
const sfb = { fontFamily:"'Arial Black','Helvetica Neue',sans-serif" };
const wcard = (extra={}) => ({ background:"#fff", borderRadius:16, ...extra });

const svcColor = "#FFD700";

// ─── CRYPTO: SHA-256 via Web Crypto (no plain-text passwords) ────────────────
const sha256 = async (str) => {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,"0")).join("");
};

// ─── SHARED DB via window.storage (shared=true → tutti i dispositivi) ─────────
// window.storage è l'API nativa dell'artifact con shared: true
// tutti gli utenti/dispositivi leggono/scrivono lo stesso DB.
const DB_KEY     = "dino:db";      // snapshot condiviso (tutti i device)
const SESSION_LS = "dino:session"; // sessione locale (solo questo device)

const hasWS = () => typeof window !== "undefined" && typeof window.storage?.get === "function";

// ─── BOOKING RULES ─────────────────────────────────────────────────────────
const MAX_FUTURE_APPTS        = 3;   // Fix #7: max appuntamenti futuri per utente
const MIN_BOOKING_BUFFER_MINS = 30;  // Fix #6: anticipo minimo in minuti
const DB_PRUNE_DAYS           = 90;  // Fix #8: appuntamenti più vecchi di N giorni

// Fix #3: valida snapshot — previene crash da JSON corrotto
const validateSnap = (raw) => {
  if (!raw || typeof raw !== "object") return null;
  return {
    users:         Array.isArray(raw.users)       ? raw.users       : [],
    pendingUsers:  Array.isArray(raw.pendingUsers) ? raw.pendingUsers : [],
    allAppts:      Array.isArray(raw.allAppts)
                   ? raw.allAppts.filter(a => a && typeof a.id !== "undefined" && a.data && a.orario)
                   : [],
    services:      Array.isArray(raw.services)    ? raw.services    : INIT_SERVICES,
    blocked:       Array.isArray(raw.blocked)      ? raw.blocked      : [],
    adminNotifs:   Array.isArray(raw.adminNotifs)  ? raw.adminNotifs  : [],
    approvalQueue: (raw.approvalQueue && typeof raw.approvalQueue === "object")
                   ? raw.approvalQueue : {},
    ts:            typeof raw.ts === "number"      ? raw.ts           : 0,
  };
};

// Fix #3: legge + valida — JSON corrotto restituisce null
const dbRead = async () => {
  if (!hasWS()) return null;
  try {
    const r = await window.storage.get(DB_KEY, true);
    if (!r?.value) return null;
    let parsed;
    try { parsed = JSON.parse(r.value); } catch { return null; }
    return validateSnap(parsed);
  } catch { return null; }
};

// Fix #8: scrive snapshot dopo aver potato appuntamenti scaduti
const dbWrite = async (snap) => {
  if (!hasWS()) return;
  try {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - DB_PRUNE_DAYS);
    const cutoffStr = cutoff.toISOString().slice(0, 10);
    const pruned = { ...snap, allAppts: (snap.allAppts||[]).filter(a => a.data >= cutoffStr) };
    await window.storage.set(DB_KEY, JSON.stringify(pruned), true);
  } catch {}
};

// ─── DISTRIBUTED MUTEX ──────────────────────────────────────────────────────
//
//  Invarianti temporali che DEVONO essere rispettate:
//    LOCK_HEARTBEAT < LOCK_TTL / 2          (rinnovo prima della scadenza)
//    LOCK_WAIT      > LOCK_TTL + CLOCK_SKEW (il waiter vede sempre scadere il lock stale)
//
const LOCK_KEY          = "dino:lock";
const LOCK_TTL          = 8000;   // ms — TTL per client crashati
const CLOCK_SKEW_BUFFER = 3000;   // ms — tolleranza massima di clock skew tra device
const LOCK_WAIT         = 15000;  // ms — deve essere > LOCK_TTL + CLOCK_SKEW_BUFFER
const LOCK_SETTLE       = 150;    // ms — finestra settle: risolve scritture concorrenti
const LOCK_HEARTBEAT    = 2000;   // ms — intervallo rinnovo (< LOCK_TTL / 2)

// ID univoco per tab/sessione — rigenerato ad ogni ricarica pagina (Fix #4)
const _clientId = Math.random().toString(36).slice(2) + Date.now().toString(36);

// Stato di ownership a livello di modulo (non React state — sopravvive ai re-render)
let _lockHeld     = false; // true solo mentre QUESTA tab possiede il lock
let _currentNonce = null;  // nonce scritto con l'entry lock corrente

const _lockRead = async () => {
  try { const r = await window.storage.get(LOCK_KEY, true); return r ? JSON.parse(r.value) : null; }
  catch { return null; }
};

// acquireLock — serializza tutte le sezioni critiche tra tutti i client.
//
// Algoritmo:
//   1. Lock stale se assente O age > LOCK_TTL + CLOCK_SKEW_BUFFER
//      (buffer di skew evita di scadere prematuramente un lock di un client slow-clock)
//   2. Scrivi { id, ts, nonce } — il nonce previene lo split-brain al readback
//   3. Aspetta LOCK_SETTLE ms (last-write-wins risolve scritture simultanee)
//   4. Verifica: acquisisci SOLO se id E nonce corrispondono a ciò che abbiamo scritto
//   5. Back-off con jitter, riprova fino a LOCK_WAIT ms
//
// Re-entry guard: stessa tab che chiama acquireLock mentre già tiene il lock
// restituisce true subito — previene deadlock su sezioni critiche annidate.
const acquireLock = async () => {
  if (_lockHeld) return true; // re-entry guard

  const start = Date.now();
  while (Date.now() - start < LOCK_WAIT) {
    const existing = await _lockRead();
    // Lock stale se: assente, o età > TTL + buffer di clock skew.
    // Il buffer garantisce che un client con clock lento abbia 3s di margine
    // prima che altri considerino il suo lock scaduto.
    const isStale = !existing || (Date.now() - existing.ts > LOCK_TTL + CLOCK_SKEW_BUFFER);

    if (isStale) {
      // Nonce previene lo split-brain: due client che scrivono simultaneamente
      // vengono risolti da last-write-wins; dopo LOCK_SETTLE un solo nonce sopravvive.
      const nonce = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
      try {
        await window.storage.set(
          LOCK_KEY,
          JSON.stringify({ id: _clientId, ts: Date.now(), nonce }),
          true
        );
      } catch { /* errore storage — riprova al prossimo ciclo */ }

      await new Promise(r => setTimeout(r, LOCK_SETTLE));

      // Il readback deve corrispondere sia a id che a nonce.
      // Una discordanza significa che un altro client ha vinto la gara.
      const check = await _lockRead();
      if (check?.id === _clientId && check?.nonce === nonce) {
        _lockHeld     = true;
        _currentNonce = nonce;
        return true;
      }
    }

    // Back-off con jitter completo — riduce la pressione di contesa (thundering herd)
    const elapsed = Date.now() - start;
    const backoff  = Math.min(100 + Math.random() * 300, LOCK_WAIT - elapsed);
    if (backoff <= 0) break;
    await new Promise(r => setTimeout(r, backoff));
  }
  return false; // timeout
};

// Heartbeat — rinnova il timestamp del lock ogni LOCK_HEARTBEAT ms.
// Conserva il nonce originale: solo ts viene aggiornato.
// Se il nonce non corrisponde più (lock rubato per clock skew), si auto-termina.
const startLockHeartbeat = () => {
  const capturedNonce = _currentNonce;
  const id = setInterval(async () => {
    if (!_lockHeld || !capturedNonce) { clearInterval(id); return; }
    try {
      const lock = await _lockRead();
      if (lock?.id === _clientId && lock?.nonce === capturedNonce) {
        // Rinfresca ts, mantiene nonce stabile per verifica identità
        await window.storage.set(
          LOCK_KEY,
          JSON.stringify({ id: _clientId, ts: Date.now(), nonce: capturedNonce }),
          true
        );
      } else {
        // Lock rubato (clock skew ne ha scaduto il TTL, altro client ha acquisito)
        _lockHeld = false; _currentNonce = null;
        clearInterval(id);
      }
    } catch {}
  }, LOCK_HEARTBEAT);
  return () => clearInterval(id);
};

// verifyLockOwnership — da chiamare prima di ogni dbWrite in sezione critica.
// Cattura il caso edge in cui il lock sia stato rubato silenziosamente per clock skew
// tra l'ultimo heartbeat e l'operazione corrente.
const verifyLockOwnership = async () => {
  if (!_lockHeld || !_currentNonce) return false;
  try {
    const lock = await _lockRead();
    return lock?.id === _clientId && lock?.nonce === _currentNonce;
  } catch { return false; }
};

// releaseLock — azzera lo stato locale prima di rimuovere dallo storage.
// Azzera _lockHeld prima per permettere subito a polling e debounce di riprendere,
// anche in caso di errore nella delete.
const releaseLock = async () => {
  _lockHeld     = false;
  _currentNonce = null;
  try {
    const lock = await _lockRead();
    if (lock?.id === _clientId) await window.storage.delete(LOCK_KEY, true);
  } catch {}
};

// Rilascio best-effort al chiusura della pagina.
// La delete è asincrona e potrebbe non completarsi; il TTL fa da cleanup finale.
if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", () => {
    if (_lockHeld) {
      _lockHeld = false; _currentNonce = null;
      try { window.storage.delete(LOCK_KEY, true).catch(() => {}); } catch {}
    }
  });
}

// Sessione locale: screen + utente loggato (non condivisi tra device)
const sessionLoad = () => { try { return JSON.parse(localStorage.getItem(SESSION_LS)||"null"); } catch { return null; } };
const sessionSave = (d)  => { try { localStorage.setItem(SESSION_LS, JSON.stringify(d)); } catch {} };


const _session = { screen:"login", user:null };

// ─── ROOT ─────────────────────────────────────────────────────────────────────
function App() {
  // ── State (inizialmente vuoto, caricato dal DB condiviso) ──────────────────
  const [screen,        setScreen]        = useState("login");
  const [loggedUser,    setLoggedUser]    = useState(null);
  const [users,         setUsers]         = useState([]);
  const [pendingUsers,  setPendingUsers]  = useState([]);
  const [pendingEmail,  setPendingEmail]  = useState(null);
  const [allAppts,      setAllAppts]      = useState([]);
  const [services,      setServices]      = useState(INIT_SERVICES);
  const [blocked,       setBlocked]       = useState([]);
  const [adminNotifs,   setAdminNotifs]   = useState([]);
  const [clientNotifs,  setClientNotifs]  = useState([]); // locale: per-device
  const [approvalQueue, setApprovalQueue] = useState({});
  const [tick,          setTick]          = useState(0);
  const [showNotifPrompt, setShowNotifPrompt] = useState(false);
  const [adminPopup,    setAdminPopup]    = useState(null);
  const [dbReady,       setDbReady]       = useState(false);
  const [syncStatus,    setSyncStatus]    = useState("loading");
  const [needsAdminSetup, setNeedsAdminSetup] = useState(false); // wizard prima-installazione

  // Refs per sync senza loop
  const lastSyncTs   = useRef(0);
  const isSyncing    = useRef(false);
  const pendingWrite = useRef(null);

  // ── Caricamento iniziale dal DB condiviso ──────────────────────────────────
  useEffect(()=>{
    const init = async () => {
      // Ripristina sessione locale (per-device: screen, utente, notif cliente)
      const sess = sessionLoad();
      if(sess?.loggedUser){ setLoggedUser(sess.loggedUser); _session.user=sess.loggedUser; }
      if(sess?.screen && sess.screen!=="login"){ setScreen(sess.screen); _session.screen=sess.screen; }
      setShowNotifPrompt(sess?.showNotifPrompt ?? true);

      const snap = await dbRead();

      if(snap && snap.users?.length > 0){
        // DB già presente: carica stato condiviso
        isSyncing.current = true;
        setUsers(snap.users);
        setPendingUsers(snap.pendingUsers||[]);
        setAllAppts(snap.allAppts||[]);
        setServices(snap.services||INIT_SERVICES);
        setBlocked(snap.blocked||[]);
        setAdminNotifs(snap.adminNotifs||[]);
        setApprovalQueue(snap.approvalQueue||{});
        lastSyncTs.current = snap.ts || 0;
        setTimeout(()=>{ isSyncing.current=false; },100);
      } else {
        // Prima installazione: seed DB demo
        const hash = await sha256("Mario123!");
        const seedUsers = [{ email:"mario@email.it", passwordHash:hash, nome:"Mario", cognome:"Verdi", telefono:"3331234567", approved:true }];
        const seedAppts = [
          { id:1, nome:"Marco",  cognome:"Rossi",   telefono:"3331234567", servizio:"Taglio Uomo", data:todayStr(), orario:"09:30", duration:35, userEmail:null, status:"confirmed" },
          { id:2, nome:"Luca",   cognome:"Ferrari", telefono:"3479876543", servizio:"Taglio Uomo", data:todayStr(), orario:"10:40", duration:35, userEmail:null, status:"confirmed" },
          { id:3, nome:"Andrea", cognome:"Bianchi", telefono:"3205554433", servizio:"Taglio Uomo", data:todayStr(), orario:"15:30", duration:35, userEmail:null, status:"confirmed" },
        ];
        const seedNotifs = [
          { id:1, read:false, time:"2 min fa", text:"Marco Rossi → Taglio Uomo — oggi 09:30", type:"new" },
          { id:2, read:false, time:"5 min fa", text:"Luca Ferrari → Taglio Uomo — oggi 10:40", type:"new" },
          { id:3, read:false, time:"8 min fa", text:"Andrea Bianchi → Taglio Uomo — oggi 15:30", type:"new" },
        ];
        setUsers(seedUsers); setAllAppts(seedAppts); setAdminNotifs(seedNotifs);
        const ts = Date.now();
        await dbWrite({ users:seedUsers, pendingUsers:[], allAppts:seedAppts, services:INIT_SERVICES,
          blocked:[], adminNotifs:seedNotifs, approvalQueue:{}, ts });
        lastSyncTs.current = ts;
      }

      // Se non c'è ancora una password admin impostata, mostra il wizard di setup
      if(!localStorage.getItem("dino:adminHash")) {
        setNeedsAdminSetup(true);
      }

      setDbReady(true);
      setSyncStatus(hasWS()?"synced":"offline");
    };
    init();
  },[]); // eslint-disable-line

  // ── Salva sessione locale ad ogni cambio di screen/utente ─────────────────
  useEffect(()=>{
    _session.screen=screen; _session.user=loggedUser;
    sessionSave({ loggedUser, screen, showNotifPrompt });
  },[screen, loggedUser, showNotifPrompt]);

  // ── Scrivi snapshot condiviso ad ogni cambio di stato (debounced 400ms) ────
  // Guard attivi:
  //  • isSyncing.current  — non scrivere mentre si applica stato remoto
  //  • _lockHeld          — non scrivere mentre questa tab tiene il mutex
  //                          (evita race con il ciclo read→write del lock-holder)
  //  • scheduledAt guard  — scarta se il DB remoto è già più recente
  useEffect(()=>{
    if(!dbReady || isSyncing.current || _lockHeld) return;
    if(pendingWrite.current) clearTimeout(pendingWrite.current);
    const scheduledAt = Date.now();
    pendingWrite.current = setTimeout(async ()=>{
      if (_lockHeld) return; // ri-verifica al momento di esecuzione
      const remote = await dbRead();
      if(remote && remote.ts > scheduledAt) return; // write più recente già presente
      const ts = Date.now();
      await dbWrite({ users, pendingUsers, allAppts, services, blocked, adminNotifs, approvalQueue, ts });
      lastSyncTs.current = ts;
    }, 400);
    return ()=>{ if(pendingWrite.current) clearTimeout(pendingWrite.current); };
  },[users, pendingUsers, allAppts, services, blocked, adminNotifs, approvalQueue, dbReady]); // eslint-disable-line

  // ── Polling ogni 5s: rileva cambiamenti da altri dispositivi ──────────────
  useEffect(()=>{
    if(!dbReady) return;
    const poll = async ()=>{
      // Non applicare stato remoto mentre questa tab è in sezione critica:
      // il lock-holder scriverà lui stesso il DB aggiornato al termine.
      if (_lockHeld) { setSyncStatus("synced"); return; }

      const snap = await dbRead();
      if(!snap){ setSyncStatus("offline"); return; }
      if(snap.ts <= lastSyncTs.current){ setSyncStatus("synced"); return; }
      // Dati remoti più recenti: aggiorna stato locale
      isSyncing.current = true;
      setUsers(snap.users||[]);
      setPendingUsers(snap.pendingUsers||[]);
      setAllAppts(snap.allAppts||[]);
      setServices(snap.services||INIT_SERVICES);
      setBlocked(snap.blocked||[]);
      setAdminNotifs(snap.adminNotifs||[]);
      setApprovalQueue(snap.approvalQueue||{});
      lastSyncTs.current = snap.ts;
      setSyncStatus("synced");
      setTick(t=>t+1); // aggiorna slot/orari
      setTimeout(()=>{ isSyncing.current=false; }, 300); // 300ms > tempo tipico di re-render
    };
    // Fix #5: jitter 1750-2500ms — evita polling simultaneo
    const jitter = 1750 + Math.random() * 750;
    const id = setInterval(poll, jitter);
    return ()=>clearInterval(id);
  },[dbReady]);

  // ── Tick ogni 20s per scadenza slot ───────────────────────────────────────
  useEffect(()=>{ const id=setInterval(()=>setTick(t=>t+1),20000); return ()=>clearInterval(id); },[]);


  // ── Email indices – O(1) duplicate check ──────────────────────────────────
  // emailSet covers both approved users AND pending users
  const emailSet = useMemo(()=>{
    const s = new Set();
    users.forEach(u=>s.add(u.email.trim().toLowerCase()));
    pendingUsers.forEach(u=>s.add(u.email.trim().toLowerCase()));
    return s;
  },[users, pendingUsers]);

  // ── Appointment indices – O(1) lookup by date and by userEmail ────────────
  const apptsByDate = useMemo(()=>{
    const m = new Map();
    allAppts.forEach(a=>{
      if(!m.has(a.data)) m.set(a.data,[]);
      m.get(a.data).push(a);
    });
    return m;
  },[allAppts]);

  const apptsByEmail = useMemo(()=>{
    const m = new Map();
    allAppts.forEach(a=>{
      if(!a.userEmail) return;
      if(!m.has(a.userEmail)) m.set(a.userEmail,[]);
      m.get(a.userEmail).push(a);
    });
    return m;
  },[allAppts]);

  // ── My appointments (memoized, upcoming-first sort) ───────────────────────
  const myAppts = useMemo(()=>{
    if(!loggedUser) return [];
    const raw = apptsByEmail.get(loggedUser.email) || [];
    const ts = todayStr(), nm = nowMins();
    return [...raw].sort((a,b)=>{
      const aOk = a.data>ts||(a.data===ts&&toMins(a.orario)+a.duration>nm);
      const bOk = b.data>ts||(b.data===ts&&toMins(b.orario)+b.duration>nm);
      if(aOk!==bOk) return aOk?-1:1;
      if(aOk) return a.data===b.data?a.orario.localeCompare(b.orario):a.data.localeCompare(b.data);
      return a.data===b.data?b.orario.localeCompare(a.orario):b.data.localeCompare(a.data);
    });
  },[apptsByEmail, loggedUser, tick]); // tick so it refreshes when minute changes

  // ── Handlers (useCallback so child components don't re-render) ────────────
  const handleBook = useCallback(async (appt, onConflict) => {
    const gotLock = await acquireLock();
    if (!gotLock) { onConflict?.("busy"); return; }
    const stopHeartbeat = startLockHeartbeat(); // Fix #1

    try {
      const svc = services.find(s=>s.name===appt.servizio);
      const dur  = svc?.duration || 35;
      const newStart = toMins(appt.orario), newEnd = newStart + dur;

      // Fix #6: blocca slot passati o entro MIN_BOOKING_BUFFER_MINS minuti
      if (appt.data < todayStr() || (appt.data === todayStr() && newStart <= nowMins() + MIN_BOOKING_BUFFER_MINS)) {
        onConflict?.("past"); return;
      }

      const freshSnap  = await dbRead();
      const freshAppts = freshSnap?.allAppts || allAppts;

      // Fix #7: limite appuntamenti futuri per utente
      if (loggedUser?.email) {
        const today = todayStr(), nowM = nowMins();
        const futureCount = freshAppts.filter(a =>
          a.userEmail === loggedUser.email &&
          (a.data > today || (a.data === today && toMins(a.orario) + (a.duration||35) > nowM))
        ).length;
        if (futureCount >= MAX_FUTURE_APPTS) { onConflict?.("limit"); return; }
      }

      const dayAppts = freshAppts.filter(a=>a.data===appt.data);
      const conflict = dayAppts.some(a=>{
        const aStart=toMins(a.orario), aEnd=aStart+(a.duration||35);
        return newStart < aEnd && newEnd > aStart;
      });
      if(conflict){
        isSyncing.current = true;
        setAllAppts(freshAppts);
        setTimeout(()=>{ isSyncing.current=false; },100);
        onConflict?.("taken"); return;
      }

      const full = { ...appt,
        id: Date.now() * 1000 + Math.floor(Math.random() * 999), // ms + sub-ms random
        duration: dur, userEmail: loggedUser?.email||null, status: "confirmed" };
      const newAppts = [...freshAppts, full];

      // Verifica ownership prima di scrivere: cattura il caso in cui il lock
      // sia stato rubato silenziosamente per clock skew tra l'ultimo heartbeat e ora.
      if (!(await verifyLockOwnership())) throw new Error("lock_lost");

      // Re-read per merge: altri client possono aver scritto su campi non-allAppts
      // (blocked, services, users...) mentre eravamo in elaborazione.
      // Dato che teniamo il lock, solo noi potevamo scrivere allAppts → merge sicuro.
      const writeBase = (await dbRead()) || freshSnap || {};
      const ts = Date.now();
      await dbWrite({ ...writeBase, allAppts: newAppts, ts });
      lastSyncTs.current = ts;

      isSyncing.current = true;
      setAllAppts(newAppts);
      setTimeout(()=>{ isSyncing.current=false; },300);

      setAdminNotifs(p=>[{ id:Date.now(), read:false, time:"Adesso", type:"new",
        text:`${appt.nome} ${appt.cognome} → ${appt.servizio} — ${fmtShort(appt.data)} ${appt.orario}` },...p]);
      setAdminPopup({ nome:appt.nome, cognome:appt.cognome, servizio:appt.servizio, data:appt.data, orario:appt.orario, fine:addMins(appt.orario,dur) });
      setClientNotifs(p=>[{ id:Date.now()+1, read:false, type:"conferma", time:"Adesso",
        text:`✅ Prenotazione confermata: ${appt.servizio} il ${fmtShort(appt.data)} alle ${appt.orario}` },...p]);
    } finally {
      stopHeartbeat();
      await releaseLock();
    }
  },[services, loggedUser, allAppts]);

  const handleCancelAppt = useCallback(async (id) => {
    const gotLock = await acquireLock();
    if (!gotLock) return;
    const stopHeartbeat = startLockHeartbeat(); // Fix #1
    try {
      const freshSnap  = await dbRead();
      const freshAppts = freshSnap?.allAppts || [];
      const appt = freshAppts.find(a=>a.id===id);
      if(!appt) return;
      const newAppts = freshAppts.filter(a=>a.id!==id);

      if (!(await verifyLockOwnership())) throw new Error("lock_lost");
      const writeBase = (await dbRead()) || freshSnap || {};
      const ts = Date.now();
      await dbWrite({ ...writeBase, allAppts: newAppts, ts });
      lastSyncTs.current = ts;
      isSyncing.current = true;
      setAllAppts(newAppts);
      setTimeout(()=>{ isSyncing.current=false; },300);
      setClientNotifs(cn=>[{ id:Date.now(), read:false, type:"cancel", time:"Adesso",
        text:`❌ Appuntamento del ${fmtShort(appt.data)} alle ${appt.orario} annullato.` },...cn]);
      setAdminNotifs(an=>[{ id:Date.now()+1, read:false, time:"Adesso", type:"cancel",
        text:`❌ Annullato: ${appt.nome} ${appt.cognome} — ${fmtShort(appt.data)} ${appt.orario}` },...an]);
      setAdminPopup({ nome:appt.nome, cognome:appt.cognome, servizio:appt.servizio,
        data:appt.data, orario:appt.orario, fine:addMins(appt.orario,appt.duration||35), cancelled:true });
    } finally { stopHeartbeat(); await releaseLock(); }
  },[]);

  // handleLogin is async: compares SHA-256 hashes, never plain-text passwords
  const handleLogin = useCallback(async (email, password, setLoading, setErr) => {
    setLoading(true); setErr(null);
    try {
      const hash = await sha256(password);
      const norm = email.trim().toLowerCase();
      // Admin login: confronta con hash SHA-256 salvato in localStorage (mai testo in chiaro)
      if(norm === ADMIN_EMAIL.toLowerCase()) {
        const adminHash = localStorage.getItem("dino:adminHash");
        if(!adminHash){ setErr("Password admin non impostata. Ricarica la pagina."); setLoading(false); return; }
        if(hash === adminHash){ setScreen("admin"); setLoading(false); return; }
        setErr("Email o password non corretti"); setLoading(false); return;
      }
      const u = users.find(x=>x.email.trim().toLowerCase()===norm && x.passwordHash===hash);
      if(u){
        setLoggedUser(u);
        const pending = approvalQueue[u.email];
        if(pending){ setClientNotifs(p=>[pending,...p]); setApprovalQueue(q=>{ const n={...q}; delete n[u.email]; return n; }); }
        setScreen("customer"); setLoading(false); return;
      }
      const pendingU = pendingUsers.find(x=>x.email.trim().toLowerCase()===norm && x.passwordHash===hash);
      if(pendingU){ setErr("⏳ Account in attesa di approvazione dall'amministratore"); setLoading(false); return; }
      setErr("Email o password non corretti");
    } catch { setErr("Errore di sistema, riprova"); }
    setLoading(false);
  },[users, pendingUsers, approvalQueue]);

  const handleRegister = useCallback(async (userData, onError, onLoading) => {
    const norm = userData.email.trim().toLowerCase();
    if(emailSet.has(norm)){ onError("email"); return; } // check locale rapido
    onLoading(true);
    // Fix #10: lock distribuito — evita doppia registrazione cross-device
    const gotLock = await acquireLock();
    if(!gotLock){ onError("generic"); onLoading(false); return; }
    const stopHeartbeat = startLockHeartbeat();
    try {
      const passwordHash = await sha256(userData.password);
      const freshSnap = await dbRead();
      const allReg = [...(freshSnap?.users||[]), ...(freshSnap?.pendingUsers||[])];
      if(allReg.some(u => u.email.trim().toLowerCase() === norm)){ onError("email"); return; }
      if (!(await verifyLockOwnership())) throw new Error("lock_lost");

      // Re-read per merge + ri-verifica finale email su snap più aggiornato
      const writeBase = (await dbRead()) || freshSnap || {};
      const allRegFinal = [...(writeBase.users||[]), ...(writeBase.pendingUsers||[])];
      if (allRegFinal.some(u => u.email.trim().toLowerCase() === norm)) { onError("email"); return; }

      const { password: _pw, ...safeData } = userData;
      const newUser    = { ...safeData, passwordHash,
        id: Date.now() * 1000 + Math.floor(Math.random() * 999),
        registeredAt: new Date().toLocaleString("it-IT") };
      const newPending = [...(writeBase.pendingUsers||[]), newUser];
      const newNotif   = { id: Date.now()+2, read:false, time:"Adesso", type:"register",
        text:`🆕 Nuova richiesta: ${userData.nome} ${userData.cognome} (${userData.email})` };
      const newNotifs  = [newNotif, ...(writeBase.adminNotifs||[])];
      const ts = Date.now();
      await dbWrite({ ...writeBase, pendingUsers:newPending, adminNotifs:newNotifs, ts });
      lastSyncTs.current = ts;
      isSyncing.current = true;
      setPendingUsers(newPending); setAdminNotifs(newNotifs);
      setTimeout(()=>{ isSyncing.current=false; },300);
      setPendingEmail(norm); setScreen("pending");
    } catch { onError("generic"); }
    finally { stopHeartbeat(); await releaseLock(); onLoading(false); }
  },[emailSet]);

  const handleApproveUser = useCallback((id) => {
    setPendingUsers(p=>{
      const u = p.find(x=>x.id===id);
      if(!u) return p;
      setUsers(prev=>[...prev,{...u, approved:true}]);
      setApprovalQueue(q=>({...q,[u.email]:{ id:Date.now(), read:false, type:"approved", time:"Adesso",
        text:`✅ Benvenuto su Dino Barber! Il tuo account è stato approvato. Puoi ora prenotare i tuoi appuntamenti.`
      }}));
      return p.filter(x=>x.id!==id);
    });
  },[]);

  const handleRejectUser = useCallback((id) => {
    setPendingUsers(p=>{
      const u = p.find(x=>x.id===id);
      if(u) setApprovalQueue(q=>({...q,[u.email]:{ id:Date.now(), read:false, type:"rejected", time:"Adesso",
        text:`❌ La tua richiesta di accesso a Dino Barber è stata rifiutata. Contatta il barbiere per maggiori informazioni.`
      }}));
      return p.filter(x=>x.id!==id);
    });
  },[]);

  const handleNotifPermission = useCallback(async (allow) => {
    setShowNotifPrompt(false);
    if(allow && "Notification" in window){ try{ await Notification.requestPermission(); }catch(e){} }
  },[]);

  const handleLogout = useCallback(()=>{ _session.screen="login"; _session.user=null; setLoggedUser(null); setScreen("login"); },[]);

  if(!dbReady) return (
    <div style={{display:"flex",alignItems:"center",justifyContent:"center",minHeight:"100vh",background:"#0a0a0a",flexDirection:"column",gap:16}}>
      <div style={{fontSize:52}}>✂</div>
      <div style={{...sfb,fontSize:22,color:"#FFD700",letterSpacing:"0.15em"}}>DINO BARBER</div>
      <div style={{...sf,fontSize:11,color:"#555",marginTop:8}}>Connessione al server...</div>
      <div style={{width:40,height:3,background:"#1a1500",borderRadius:2,marginTop:4,overflow:"hidden",position:"relative"}}>
        <div style={{position:"absolute",left:"-100%",width:"100%",height:"100%",background:"#FFD700",borderRadius:2,
          animation:"slide 1.2s infinite"}}/>
      </div>
      <style>{`@keyframes slide{0%{left:-100%}100%{left:100%}}`}</style>
    </div>
  );

  // Wizard primo avvio: imposta password admin prima di mostrare qualsiasi schermata
  if(needsAdminSetup) return (
    <AdminSetupWizard onComplete={async(pw)=>{
      localStorage.setItem("dino:adminHash", await sha256(pw));
      setNeedsAdminSetup(false);
    }}/>
  );

  if(screen==="pending") return <PendingScreen users={users} pendingEmail={pendingEmail} onBack={()=>setScreen("login")}/>;
  if(screen==="login") return <>
    {showNotifPrompt&&<NotifPrompt onAllow={()=>handleNotifPermission(true)} onDeny={()=>handleNotifPermission(false)}/>}
    <LoginScreen onLogin={handleLogin} onGoRegister={()=>setScreen("register")} syncStatus={syncStatus}/>
  </>;
  if(screen==="register") return <RegisterScreen onRegister={handleRegister} onGoLogin={()=>setScreen("login")} syncStatus={syncStatus}/>;
  if(screen==="admin") return <AdminPanel
    allAppts={allAppts} setAllAppts={setAllAppts} apptsByDate={apptsByDate}
    services={services} setServices={setServices}
    blocked={blocked} setBlocked={setBlocked}
    notifs={adminNotifs} setNotifs={setAdminNotifs}
    users={users} pendingUsers={pendingUsers}
    onApprove={handleApproveUser} onReject={handleRejectUser}
    onLogout={handleLogout} tick={tick}
    adminPopup={adminPopup} setAdminPopup={setAdminPopup}
    syncStatus={syncStatus}
    dbSnapshot={{ users, pendingUsers, allAppts, services, blocked, adminNotifs, approvalQueue }}
    onRestoreDb={async(snap)=>{
      isSyncing.current=true;
      setUsers(snap.users||[]); setPendingUsers(snap.pendingUsers||[]);
      setAllAppts(snap.allAppts||[]); setServices(snap.services||INIT_SERVICES);
      setBlocked(snap.blocked||[]); setAdminNotifs(snap.adminNotifs||[]);
      setApprovalQueue(snap.approvalQueue||{});
      const ts=Date.now();
      await dbWrite({...snap,ts}); lastSyncTs.current=ts;
      setTimeout(()=>{ isSyncing.current=false; },300);
    }}/>

  return (
    <CustomerApp services={services} allAppts={allAppts} blocked={blocked}
      apptsByDate={apptsByDate}
      myAppts={myAppts} onBook={handleBook} onCancelAppt={handleCancelAppt}
      clientNotifs={clientNotifs} setClientNotifs={setClientNotifs}
      loggedUser={loggedUser} onLogout={handleLogout} tick={tick}
      syncStatus={syncStatus}/>
  );
}


// ═══════════════════════════════════════════════════════════════════════════════
// WEB LAYOUT SYSTEM — sostituisce il componente Phone con un vero layout web
// responsive. Nessuna modifica alla logica applicativa sopra.
// ═══════════════════════════════════════════════════════════════════════════════

// ─── RESPONSIVE BREAKPOINT HOOK ──────────────────────────────────────────────
function useBreakpoint() {
  const [w, setW] = useState(()=> typeof window !== "undefined" ? window.innerWidth : 1200);
  useEffect(()=>{
    const h = () => setW(window.innerWidth);
    window.addEventListener("resize", h);
    return () => window.removeEventListener("resize", h);
  },[]);
  return { isMobile: w < 768, isTablet: w >= 768 && w < 1080, isDesktop: w >= 1080 };
}

// ─── GLOBAL CSS ───────────────────────────────────────────────────────────────
function GlobalStyles() {
  return (
    <style>{`
      *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
      html { scroll-behavior: smooth; }
      body { background: #0a0a0a; color: #fff; -webkit-tap-highlight-color: transparent; overflow-x: hidden; }
      ::-webkit-scrollbar { width: 5px; height: 5px; }
      ::-webkit-scrollbar-track { background: #111; }
      ::-webkit-scrollbar-thumb { background: #2a2a2a; border-radius: 3px; }
      ::-webkit-scrollbar-thumb:hover { background: #3a3a3a; }
      input, select, button, textarea { font-family: inherit; }
      a { text-decoration: none; color: inherit; }
      button { cursor: pointer; }
      input::placeholder { color: #444; }
      @keyframes slideUp { from { opacity:0; transform:translateY(16px); } to { opacity:1; transform:translateY(0); } }
      @keyframes fadeIn  { from { opacity:0; } to { opacity:1; } }
      @keyframes pulse   { 0%,100% { opacity:1; } 50% { opacity:0.4; } }
      @keyframes shimmer { 0% { left:-100%; } 100% { left:100%; } }
      .db-animate { animation: slideUp 0.28s ease both; }
      .db-fadein  { animation: fadeIn  0.22s ease both; }
      /* Hover states for interactive cards */
      .db-card-hover { transition: border-color 0.18s, box-shadow 0.18s; }
      .db-card-hover:hover { border-color: #333 !important; box-shadow: 0 4px 24px rgba(0,0,0,0.4); }
      .db-nav-btn { transition: color 0.15s, background 0.15s; }
      .db-nav-btn:hover { color: #FFD700 !important; background: rgba(255,215,0,0.06) !important; }
      .db-nav-btn.active { color: #FFD700 !important; }
      .db-slot-btn { transition: background 0.12s, color 0.12s; }
      .db-slot-btn:hover:not(:disabled) { filter: brightness(1.15); }
    `}</style>
  );
}

// ─── WEB LAYOUT WRAPPER ───────────────────────────────────────────────────────
// Rimpiazza Phone: niente cornice telefono, niente orologio fake.
// Aggiunge solo GlobalStyles + indicatore di sync discreto.
function WebLayout({ children, syncStatus }) {
  const dotColor = syncStatus==="synced"?"#4CAF50":syncStatus==="offline"?"#e74c3c":"#FFD700";
  const dotLabel = syncStatus==="synced"?"Dati sincronizzati":syncStatus==="offline"?"Offline – dati locali":"Sincronizzazione...";
  return (
    <div style={{ minHeight:"100vh", background:"#0a0a0a", color:"#fff",
                  fontFamily:"'Helvetica Neue',Helvetica,Arial,sans-serif" }}>
      <GlobalStyles/>
      {/* Sync indicator — piccolo pallino colorato fisso in alto a destra */}
      <div title={dotLabel} style={{ position:"fixed", top:10, right:14, zIndex:9999,
        width:8, height:8, borderRadius:"50%", background:dotColor,
        boxShadow:`0 0 7px ${dotColor}`, transition:"background 0.4s", pointerEvents:"none" }}/>
      {children}
    </div>
  );
}

// ─── NOTIF PROMPT ─────────────────────────────────────────────────────────────
// Convertito da popup iOS a banner web discreto in alto
function NotifPrompt({ onAllow, onDeny }) {
  return null;
}

// ─── PENDING APPROVAL SCREEN ──────────────────────────────────────────────────
function PendingScreen({ users, pendingEmail, onBack }) {
  const isApproved = pendingEmail && users.some(u=>u.email.trim().toLowerCase()===pendingEmail&&u.approved);
  const [dismissed, setDismissed] = useState(false);
  const showPopup = isApproved && !dismissed;

  return (
    <WebLayout syncStatus="loading">
      {/* Overlay approvazione */}
      {showPopup && (
        <div style={{ position:"fixed", inset:0, zIndex:200, display:"flex", alignItems:"center",
          justifyContent:"center", background:"rgba(0,0,0,0.88)", backdropFilter:"blur(8px)",
          padding:24, animation:"fadeIn 0.25s ease" }}>
          <div style={{ background:"#111", border:"1px solid #FFD700", borderRadius:20,
            width:"100%", maxWidth:440, overflow:"hidden",
            boxShadow:"0 32px 80px rgba(0,0,0,0.8)", animation:"slideUp 0.3s ease" }}>
            <div style={{ padding:"40px 36px", textAlign:"center" }}>
              <div style={{ fontSize:56, marginBottom:16 }}>🎉</div>
              <div style={{ ...sfb, fontSize:22, color:"#FFD700", letterSpacing:"0.04em", marginBottom:12 }}>
                Accesso Approvato!
              </div>
              <div style={{ ...sf, fontSize:14, color:"#aaa", lineHeight:1.7, marginBottom:8 }}>
                <span style={{ color:"#FFD700", fontWeight:700 }}>Dino Barber</span> ha approvato il tuo account.
              </div>
              <div style={{ ...sf, fontSize:13, color:"#666", lineHeight:1.7, marginBottom:28 }}>
                Torna al login e accedi con la tua email e password.
              </div>
              <button onClick={()=>{ setDismissed(true); onBack(); }}
                style={{ width:"100%", padding:"15px", background:"#FFD700", border:"none",
                  borderRadius:12, ...sfb, fontSize:14, color:"#000", cursor:"pointer",
                  letterSpacing:"0.05em", transition:"opacity 0.15s" }}>
                VAI AL LOGIN →
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Schermata attesa */}
      <div style={{ minHeight:"100vh", display:"flex", alignItems:"center", justifyContent:"center", padding:24 }}>
        <div style={{ width:"100%", maxWidth:480, animation:"slideUp 0.3s ease" }}>
          {/* Logo */}
          <div style={{ textAlign:"center", marginBottom:48 }}>
            <div style={{ fontSize:48, marginBottom:8 }}>✂</div>
            <div style={{ ...sfb, fontSize:28, color:"#FFD700", letterSpacing:"0.1em" }}>DINO BARBER</div>
          </div>
          {/* Status card */}
          <div style={{ background:"#111", border:"1px solid #1e1e1e", borderRadius:20, overflow:"hidden" }}>
            <div style={{ padding:"32px", textAlign:"center", borderBottom:"1px solid #1a1a1a" }}>
              <div style={{ width:72, height:72, borderRadius:"50%", background:"#0a0a0a",
                border:"2px solid #FFD700", display:"flex", alignItems:"center",
                justifyContent:"center", fontSize:32, margin:"0 auto 20px",
                animation:"pulse 2.5s infinite" }}>⏳</div>
              <div style={{ ...sfb, fontSize:22, color:"#FFD700", marginBottom:10 }}>Richiesta inviata!</div>
              <div style={{ ...sf, fontSize:14, color:"#666", lineHeight:1.7 }}>
                Il tuo account è in attesa di approvazione da parte di Dino.
              </div>
            </div>
            {/* Steps */}
            <div style={{ padding:"0 32px" }}>
              {["Dino riceve la tua richiesta","Verifica i tuoi dati","Approva il tuo account","Puoi accedere e prenotare"].map((step,i)=>(
                <div key={i} style={{ display:"flex", alignItems:"center", gap:16, padding:"16px 0",
                  borderBottom:i<3?"1px solid #151515":"none" }}>
                  <div style={{ width:28, height:28, borderRadius:"50%", background:"#0a0a0a",
                    border:"1px solid #FFD700", display:"flex", alignItems:"center",
                    justifyContent:"center", ...sfb, fontSize:11, color:"#FFD700", flexShrink:0 }}>{i+1}</div>
                  <span style={{ ...sf, fontSize:14, color:"#555" }}>{step}</span>
                </div>
              ))}
            </div>
            <div style={{ padding:32, paddingTop:24 }}>
              <BtnBig outline onClick={onBack}>← Torna al login</BtnBig>
            </div>
          </div>
        </div>
      </div>
    </WebLayout>
  );
}

// ─── LOGIN SCREEN ─────────────────────────────────────────────────────────────
// Desktop: layout 2 colonne (hero + form). Mobile: hero top, form bottom.
function LoginScreen({ onLogin, onGoRegister, syncStatus }) {
  const [email,setEmail]=useState(""); const [pass,setPass]=useState("");
  const [showPw,setShowPw]=useState(false); const [err,setErr]=useState(""); const [busy,setBusy]=useState(false);
  const { isMobile } = useBreakpoint();

  const submit = () => {
    if(!email.trim()||!pass){ setErr("Compila tutti i campi"); return; }
    onLogin(email.trim(), pass, setBusy, (e)=>setErr(e||""));
  };

  // Keyboard submit
  const onKey = (e) => { if(e.key==="Enter") submit(); };

  return (
    <WebLayout syncStatus={syncStatus}>
      <div style={{ minHeight:"100vh", display:"flex", flexDirection:isMobile?"column":"row" }}>

        {/* ── HERO PANEL (sinistra su desktop, top su mobile) ── */}
        <div style={{
          flex:isMobile?"none":"0 0 42%",
          minHeight:isMobile?220:undefined,
          background:"#000",
          position:"relative",
          display:"flex", flexDirection:"column",
          alignItems:"center", justifyContent:"center",
          padding:isMobile?"36px 24px 28px":"60px 48px",
          overflow:"hidden"
        }}>
          <Stripes/>
          <div style={{ position:"relative", zIndex:1, textAlign:isMobile?"center":"left", width:"100%" }}>
            <div style={{ fontSize:isMobile?44:64, lineHeight:1, marginBottom:20 }}>✂</div>
            <div style={{ ...sfb, fontSize:isMobile?30:48, color:"#FFD700",
              letterSpacing:"0.08em", lineHeight:1 }}>DINO</div>
            <div style={{ ...sfb, fontSize:isMobile?30:48, color:"#fff",
              letterSpacing:"0.08em", lineHeight:1, marginBottom:isMobile?16:28 }}>BARBER</div>
            {!isMobile && (
              <div style={{ width:48, height:2, background:"#FFD700", marginBottom:24 }}/>
            )}
          </div>
        </div>

        {/* ── FORM PANEL (destra su desktop, bottom su mobile) ── */}
        <div style={{
          flex:1,
          display:"flex", flexDirection:"column",
          alignItems:"center", justifyContent:"center",
          padding:isMobile?"32px 20px 48px":"60px 48px",
          background:"#0a0a0a"
        }}>
          <div style={{ width:"100%", maxWidth:400, animation:"slideUp 0.3s ease" }}>
            <div style={{ ...sfb, fontSize:28, color:"#fff", marginBottom:6 }}>Bentornato</div>
            <div style={{ ...sf, fontSize:14, color:"#444", marginBottom:36 }}>
              Accedi per prenotare il tuo appuntamento
            </div>

            <WebField label="Email">
              <WebInput type="email" value={email} onChange={v=>{setEmail(v);setErr("");}}
                placeholder="la-tua@email.it" onKeyDown={onKey}/>
            </WebField>

            <WebField label="Password" style={{marginTop:20}}>
              <div style={{ position:"relative" }}>
                <WebInput type={showPw?"text":"password"} value={pass}
                  onChange={v=>{setPass(v);setErr("");}} placeholder="••••••••"
                  padRight onKeyDown={onKey}/>
                <EyeBtn show={showPw} toggle={()=>setShowPw(v=>!v)}/>
              </div>
            </WebField>

            {err && <ErrBox msg={err}/>}

            <div style={{ marginTop:28 }}>
              <BtnBig yellow onClick={submit} disabled={busy}>
                {busy ? "Accesso in corso…" : "Accedi"}
              </BtnBig>
            </div>

            <Divider label="non hai un account?"/>
            <BtnBig outline onClick={onGoRegister}>Registrati gratis</BtnBig>

            {isMobile && (
              <div style={{ marginTop:40, ...sf, fontSize:12, color:"#2a2a2a", textAlign:"center", lineHeight:2 }}>
                <div>📞 {SHOP_PHONE}</div>
              </div>
            )}
          </div>
        </div>
      </div>
    </WebLayout>
  );
}

// ─── REGISTER SCREEN ──────────────────────────────────────────────────────────
// Centered card con form a griglia (2 col su desktop, 1 col su mobile)
function RegisterScreen({ onRegister, onGoLogin, syncStatus }) {
  const [form,setForm]=useState({nome:"",cognome:"",email:"",telefono:"",password:"",confirm:""});
  const [showPw,setShowPw]=useState(false); const [errors,setErrors]=useState({}); const [busy,setBusy]=useState(false);
  const { isMobile } = useBreakpoint();
  const set=(k,v)=>{ setForm(p=>({...p,[k]:v})); setErrors(p=>({...p,[k]:""})); };

  const validate=()=>{
    const e={};
    if(!form.nome.trim()) e.nome="Obbligatorio";
    if(!form.cognome.trim()) e.cognome="Obbligatorio";
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) e.email="Email non valida";
    if(!/^\d{10}$/.test(form.telefono.replace(/\s/g,""))) e.telefono="Inserisci esattamente 10 cifre";
    const pwErr=validatePassword(form.password); if(pwErr) e.password=pwErr;
    if(form.password!==form.confirm) e.confirm="Le password non coincidono";
    setErrors(e); return !Object.keys(e).length;
  };
  const submit=()=>{
    if(!validate()||busy) return;
    onRegister(
      { nome:form.nome.trim(), cognome:form.cognome.trim(), email:form.email.trim(),
        telefono:form.telefono.trim(), password:form.password },
      (field)=>{ setErrors(p=>({...p,[field]:field==="email"?"Email già registrata":"Errore, riprova"})); },
      setBusy
    );
  };

  const phoneDigits = form.telefono.replace(/\s/g,"");
  const phoneOk = /^\d{10}$/.test(phoneDigits);

  const col2 = { display:"grid", gridTemplateColumns:isMobile?"1fr":"1fr 1fr", gap:20 };

  return (
    <WebLayout syncStatus={syncStatus}>
      <div style={{ minHeight:"100vh", display:"flex", flexDirection:"column",
        alignItems:"center", justifyContent:"flex-start", padding:isMobile?"0":"40px 24px 60px" }}>

        {/* Header bar */}
        <div style={{ width:"100%", maxWidth:680,
          display:"flex", alignItems:"center", gap:16,
          padding:isMobile?"16px 20px":"0 0 28px" }}>
          <button onClick={onGoLogin} style={{ background:"none", border:"1px solid #1e1e1e",
            borderRadius:8, color:"#FFD700", ...sf, fontSize:13, padding:"8px 16px",
            cursor:"pointer", display:"flex", alignItems:"center", gap:6 }}>
            ← Login
          </button>
          <div style={{ ...sfb, fontSize:15, color:"#fff", letterSpacing:"0.1em" }}>✂ DINO BARBER</div>
        </div>

        {/* Form card */}
        <div style={{ width:"100%", maxWidth:680,
          background:isMobile?"#0a0a0a":"#111",
          borderRadius:isMobile?0:20,
          border:isMobile?"none":"1px solid #1e1e1e",
          padding:isMobile?"20px 20px 60px":"40px 44px",
          animation:"slideUp 0.3s ease" }}>

          <div style={{ ...sfb, fontSize:24, color:"#fff", marginBottom:6 }}>Crea account ✂</div>
          <div style={{ ...sf, fontSize:14, color:"#444", marginBottom:32 }}>
            Registrati per prenotare in pochi secondi
          </div>

          {/* Nome + Cognome */}
          <div style={col2}>
            <WebField label="Nome" error={errors.nome}>
              <WebInput type="text" value={form.nome} onChange={v=>set("nome",v)}
                placeholder="Mario" error={!!errors.nome}/>
            </WebField>
            <WebField label="Cognome" error={errors.cognome}>
              <WebInput type="text" value={form.cognome} onChange={v=>set("cognome",v)}
                placeholder="Verdi" error={!!errors.cognome}/>
            </WebField>
          </div>

          {/* Email + Telefono */}
          <div style={{...col2, marginTop:20}}>
            <WebField label="Email" error={errors.email}>
              <WebInput type="email" value={form.email} onChange={v=>set("email",v)}
                placeholder="mario@email.it" error={!!errors.email}/>
            </WebField>
            <div>
              <WebField label="Telefono" error={errors.telefono}>
                <input type="tel" value={form.telefono} maxLength={10}
                  onChange={e=>{ const v=e.target.value.replace(/[^0-9]/g,"").slice(0,10); set("telefono",v); }}
                  placeholder="3331234567 (10 cifre)"
                  style={{ width:"100%", padding:"12px 16px",
                    border:`1.5px solid ${errors.telefono?"#e74c3c":phoneOk?"#4CAF50":"#1e1e1e"}`,
                    borderRadius:10, ...sf, fontSize:14, color:"#fff", background:"#0a0a0a",
                    outline:"none", transition:"border-color 0.18s" }}/>
              </WebField>
              <div style={{ display:"flex", justifyContent:"space-between", marginTop:4 }}>
                {phoneOk && <span style={{ ...sf, fontSize:12, color:"#4CAF50" }}>✓ Valido</span>}
                <span style={{ ...sf, fontSize:12, color:"#444", marginLeft:"auto" }}>{phoneDigits.length}/10</span>
              </div>
            </div>
          </div>

          {/* Password + Conferma */}
          <div style={{...col2, marginTop:20}}>
            <WebField label="Password" error={errors.password}>
              <div style={{ position:"relative" }}>
                <WebInput type={showPw?"text":"password"} value={form.password}
                  onChange={v=>set("password",v)} placeholder="Min. 6 car."
                  error={!!errors.password} padRight/>
                <EyeBtn show={showPw} toggle={()=>setShowPw(v=>!v)}/>
              </div>
            </WebField>
            <WebField label="Conferma password" error={errors.confirm}>
              <WebInput type={showPw?"text":"password"} value={form.confirm}
                onChange={v=>set("confirm",v)} placeholder="Ripeti la password"
                error={!!errors.confirm}/>
            </WebField>
          </div>

          {/* Password strength */}
          <div style={{ display:"flex", flexWrap:"wrap", gap:12, marginTop:16, padding:"12px 16px",
            background:"#0a0a0a", border:"1px solid #161616", borderRadius:10 }}>
            {[[/[A-Z]/,"Maiuscola"],[/[0-9]/,"Numero"],[/[^A-Za-z0-9]/,"Simbolo"],[/.{6,}/,"6+ caratteri"]].map(([re,l])=>{
              const ok=re.test(form.password);
              return <div key={l} style={{ ...sf, fontSize:12,
                color:ok?"#4CAF50":"#333", display:"flex", alignItems:"center", gap:5 }}>
                <span style={{ fontSize:10 }}>{ok?"✓":"·"}</span> {l}
              </div>;
            })}
          </div>

          <div style={{ marginTop:32 }}>
            <BtnBig yellow onClick={submit}>{busy?"Registrazione in corso…":"Crea account"}</BtnBig>
          </div>
          <Divider label="hai già un account?"/>
          <BtnBig outline onClick={onGoLogin}>Accedi</BtnBig>
        </div>
      </div>
    </WebLayout>
  );
}


// ─── CUSTOMER APP ─────────────────────────────────────────────────────────────
// Desktop: sticky header + nav links + max-width content container.
// Mobile:  compact top bar + sticky bottom nav (stile originale).
function CustomerApp({ services, allAppts, apptsByDate, blocked, myAppts, onBook, onCancelAppt,
                       clientNotifs, setClientNotifs, loggedUser, onLogout, tick, syncStatus }) {
  const [tab,setTab]=useState("home");
  const [step,setStep]=useState(0);
  const [selSvc,setSelSvc]=useState(null);
  const [selDay,setSelDay]=useState(null);
  const [selTime,setSelTime]=useState(null);
  const [form,setForm]=useState({nome:loggedUser?.nome||"",cognome:loggedUser?.cognome||"",telefono:loggedUser?.telefono||""});
  const [errors,setErrors]=useState({});
  const [calYear,setCalYear]=useState(new Date().getFullYear());
  const [calMonth,setCalMonth]=useState(new Date().getMonth());
  const [optView,setOptView]=useState(null);
  const [confirmCancel,setConfirmCancel]=useState(null);
  const [notifPrefs,setNotifPrefs]=useState({promemoria:true,conferma:true,cancellazione:true});
  const [bookingConflict, setBookingConflict] = useState(null);

  const { isMobile, isTablet } = useBreakpoint();
  const isNarrow = isMobile || isTablet; // comportamento "mobile" sia su mobile che tablet

  const unread = useMemo(()=>clientNotifs.filter(n=>!n.read).length,[clientNotifs]);

  const slots = useMemo(()=>{
    if(!selDay||!selSvc) return [];
    const dateStr = localStr(selDay);
    const dayAppts = apptsByDate.get(dateStr) || [];
    return getAvailableSlots(dateStr, selSvc.duration, dayAppts, blocked);
  },[selDay, selSvc, apptsByDate, blocked, tick]); // eslint-disable-line

  useEffect(()=>{ if(selTime&&slots.length){ const s=slots.find(x=>x.time===selTime); if(!s||s.status!=="free") setSelTime(null); } },[tick]);

  const resetBooking=useCallback(()=>{
    setStep(0);setSelSvc(null);setSelDay(null);setSelTime(null);
    const now=new Date(); setCalYear(now.getFullYear()); setCalMonth(now.getMonth());
    setForm({nome:loggedUser?.nome||"",cognome:loggedUser?.cognome||"",telefono:loggedUser?.telefono||""});
    setErrors({});
  },[loggedUser]);

  const goTab=useCallback((t)=>{ setTab(t); setOptView(null); if(t==="book") resetBooking(); },[resetBooking]);

  const validateForm=()=>{
    const e={};
    if(!form.nome.trim()) e.nome="Obbligatorio";
    if(!form.cognome.trim()) e.cognome="Obbligatorio";
    if(!/^\d{10}$/.test(form.telefono.replace(/\s/g,""))) e.telefono="Inserisci esattamente 10 cifre";
    setErrors(e); return !Object.keys(e).length;
  };

  const handleConfirm=()=>{
    setBookingConflict(null);
    onBook(
      { nome:form.nome.trim(), cognome:form.cognome.trim(), telefono:form.telefono.trim(),
        servizio:selSvc.name, data:localStr(selDay), orario:selTime },
      (reason)=>{ setBookingConflict(reason||"taken"); setSelTime(null); setStep(1); }
    );
    setTimeout(()=>{
      setBookingConflict(prev=>{ if(!prev){ resetBooking(); setTab("home"); } return prev; });
    }, 50);
  };

  const today2 = useMemo(()=>{ const d=new Date(); d.setHours(0,0,0,0); return d; },[]);
  const calFirstDay = useMemo(()=>{ const d=new Date(calYear,calMonth,1).getDay(); return (d+6)%7; },[calYear,calMonth]);
  const daysInMonth = useMemo(()=>new Date(calYear,calMonth+1,0).getDate(),[calYear,calMonth]);
  const isCurrentMonth=calYear===new Date().getFullYear()&&calMonth===new Date().getMonth();
  const prevMonth=()=>{ if(isCurrentMonth)return; if(calMonth===0){setCalMonth(11);setCalYear(y=>y-1);}else setCalMonth(m=>m-1); };
  const nextMonth=()=>{ if(calMonth===11){setCalMonth(0);setCalYear(y=>y+1);}else setCalMonth(m=>m+1); };

  const NAV=[{id:"home",icon:"🏠",label:"Home"},{id:"book",icon:"🗓",label:"Prenota"},
             {id:"notifications",icon:"🔔",label:"Notifiche"},{id:"contacts",icon:"📍",label:"Contatti"},
             {id:"options",icon:"⚙️",label:"Opzioni"}];

  const headerBack=()=>{
    if(tab==="options"&&optView){setOptView(null);return;}
    if(tab==="book"&&step>0){setStep(s=>s-1);return;}
    if(tab!=="home"){goTab("home");return;}
  };

  const showBack = (tab==="book"&&step>0)||(tab!=="home"&&tab!=="book")||(tab==="options"&&optView);

  // ── HEADER DESKTOP ────────────────────────────────────────────────────────
  const DesktopHeader = () => (
    <header style={{ position:"sticky", top:0, zIndex:200, background:"rgba(10,10,10,0.96)",
      backdropFilter:"blur(12px)", borderBottom:"1px solid #161616" }}>
      <div style={{ maxWidth:1100, margin:"0 auto", padding:"0 32px",
        display:"flex", alignItems:"center", height:64, gap:32 }}>
        {/* Logo - clicca per tornare alla home */}
        <div onClick={()=>goTab("home")} style={{ ...sfb, fontSize:16, color:"#FFD700", letterSpacing:"0.12em", flexShrink:0, cursor:"pointer" }}>
          ✂ DINO BARBER
        </div>
        {/* Nav links */}
        <nav style={{ display:"flex", alignItems:"center", gap:4, flex:1 }}>
          {NAV.map(n=>(
            <button key={n.id} onClick={()=>goTab(n.id)}
              className={`db-nav-btn${tab===n.id?" active":""}`}
              style={{ background:"none", border:"none", padding:"8px 16px", borderRadius:8,
                color:tab===n.id?"#FFD700":"#555", ...sf, fontSize:14, fontWeight:tab===n.id?700:400,
                position:"relative", cursor:"pointer" }}>
              {n.label}
              {n.id==="notifications"&&unread>0&&<Bubble n={unread} top={0} right={0}/>}
              {tab===n.id && <div style={{ position:"absolute", bottom:-1, left:0, right:0,
                height:2, background:"#FFD700", borderRadius:1 }}/>}
            </button>
          ))}
        </nav>
        {/* Right side: user + logout */}
        <div style={{ display:"flex", alignItems:"center", gap:16, flexShrink:0 }}>
          {loggedUser && (
            <span style={{ ...sf, fontSize:13, color:"#444" }}>
              {loggedUser.nome} {loggedUser.cognome[0]}.
            </span>
          )}
          <button onClick={onLogout}
            style={{ ...sf, fontSize:13, color:"#555", background:"none",
              border:"1px solid #1e1e1e", borderRadius:8, padding:"7px 16px", cursor:"pointer" }}>
            Esci
          </button>
        </div>
      </div>
    </header>
  );

  // ── HEADER MOBILE ─────────────────────────────────────────────────────────
  const MobileHeader = () => (
    <header style={{ position:"sticky", top:0, zIndex:200, background:"rgba(0,0,0,0.97)",
      backdropFilter:"blur(12px)", borderBottom:"1px solid #111",
      display:"flex", alignItems:"center", justifyContent:"space-between",
      padding:"0 16px", height:52 }}>
      <button onClick={headerBack} style={{ background:"none", border:"none",
        color:"#FFD700", fontSize:24, ...sf, cursor:"pointer", padding:"4px 8px",
        opacity:showBack?1:0.2 }}>‹</button>
      <div onClick={()=>goTab("home")} style={{ ...sfb, fontSize:14, color:"#fff", letterSpacing:"0.12em", cursor:"pointer" }}>DINO BARBER</div>
      <div style={{ position:"relative", cursor:"pointer" }} onClick={()=>goTab("notifications")}>
        <span style={{ fontSize:20 }}>🔔</span>
        {unread>0&&<Bubble n={unread} top={-4} right={-4}/>}
      </div>
    </header>
  );

  // ── BOTTOM NAV MOBILE ─────────────────────────────────────────────────────
  const MobileBottomNav = () => (
    <nav style={{ position:"fixed", bottom:0, left:0, right:0, zIndex:200,
      background:"rgba(0,0,0,0.97)", backdropFilter:"blur(12px)",
      borderTop:"1px solid #161616", display:"flex", alignItems:"center" }}>
      {NAV.map(n=>(
        <div key={n.id} onClick={()=>goTab(n.id)}
          style={{ flex:1, display:"flex", flexDirection:"column", alignItems:"center",
            justifyContent:"center", gap:4, padding:"10px 0 14px",
            cursor:"pointer", position:"relative" }}>
          <span style={{ fontSize:20, opacity:tab===n.id?1:0.35 }}>{n.icon}</span>
          {n.id==="notifications"&&unread>0&&<Bubble n={unread} top={0} right={8}/>}
          <span style={{ ...sf, fontSize:9,
            color:tab===n.id?"#FFD700":"#444", fontWeight:tab===n.id?700:400 }}>{n.label}</span>
        </div>
      ))}
    </nav>
  );

  // ── STEP PROGRESS BAR (booking wizard) ───────────────────────────────────
  const StepBar = () => (
    <div style={{ display:"flex", alignItems:"center", gap:0, padding:isNarrow?"16px 16px 8px":"0 0 24px",
      borderBottom:isNarrow?"none":"1px solid #161616", marginBottom:isNarrow?0:24 }}>
      {["Servizio","Data & Ora","Dati","Conferma"].map((label,i)=>(
        <div key={i} style={{ display:"flex", alignItems:"center", flex:i<3?1:"none", minWidth:0 }}>
          <div style={{ display:"flex", alignItems:"center", gap:6, flexShrink:0 }}>
            <div style={{ width:26, height:26, borderRadius:"50%", display:"flex",
              alignItems:"center", justifyContent:"center",
              background:i<step?"#4CAF50":i===step?"#FFD700":"#1a1a1a",
              color:i<step?"#fff":i===step?"#000":"#444", fontSize:11, fontWeight:700, ...sf }}>
              {i<step?"✓":i+1}
            </div>
            <span style={{ ...sf, fontSize:isNarrow?11:13,
              color:i===step?"#fff":i<step?"#4CAF50":"#444",
              fontWeight:i===step?700:400, whiteSpace:"nowrap" }}>{label}</span>
          </div>
          {i<3 && <div style={{ flex:1, height:1, background:i<step?"#4CAF50":"#1a1a1a",
            margin:"0 8px", minWidth:8 }}/>}
        </div>
      ))}
    </div>
  );

  // ── BOOKING STEP 1: Calendar + Slots ─────────────────────────────────────
  // Desktop: 2 colonne affiancate (calendario sx, slot dx)
  const CalendarAndSlots = () => (
    <div style={{ display:isNarrow?"block":"grid",
      gridTemplateColumns:isNarrow?"1fr":"1fr 1fr", gap:24, alignItems:"start" }}>
      {/* Calendario */}
      <div style={{ ...wcard({padding:"20px", marginBottom:isNarrow?16:0}) }}>
        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:16 }}>
          <button onClick={prevMonth} disabled={isCurrentMonth}
            style={{ background:"none", border:"none", fontSize:20,
              color:isCurrentMonth?"#ddd":"#222", cursor:isCurrentMonth?"default":"pointer", padding:"0 8px" }}>‹</button>
          <div style={{ ...sf, fontSize:15, fontWeight:700, color:"#222" }}>{MONTH_NAMES[calMonth]} {calYear}</div>
          <button onClick={nextMonth}
            style={{ background:"none", border:"none", fontSize:20, color:"#222", cursor:"pointer", padding:"0 8px" }}>›</button>
        </div>
        <div style={{ display:"grid", gridTemplateColumns:"repeat(7,1fr)", gap:2, marginBottom:8 }}>
          {DAY_NAMES_SHORT.map(d=>(
            <div key={d} style={{ textAlign:"center", fontSize:11, color:"#999", ...sf, paddingBottom:4 }}>{d}</div>
          ))}
        </div>
        <div style={{ display:"grid", gridTemplateColumns:"repeat(7,1fr)", gap:4 }}>
          {Array(calFirstDay).fill(null).map((_,i)=><div key={"e"+i}/>)}
          {Array.from({length:daysInMonth},(_,i)=>{
            const dayNum=i+1, d=new Date(calYear,calMonth,dayNum);
            const dStr=localStr(d);
            const isPast=d<today2, isSun=d.getDay()===0;
            const isT=dStr===todayStr();
            const sel=selDay&&localStr(d)===localStr(selDay);
            const disabled=isPast||isSun;
            return (
              <div key={dayNum} onClick={()=>!disabled&&setSelDay(d)}
                style={{ aspectRatio:1, display:"flex", alignItems:"center", justifyContent:"center",
                  borderRadius:10, cursor:disabled?"default":"pointer", fontSize:13, ...sf,
                  background:sel?"#222":isT?"#f5f5f5":"transparent",
                  color:sel?"#fff":disabled?"#ddd":isT?"#222":"#444",
                  fontWeight:(isT||sel)?700:400,
                  border:(isT&&!sel)?"1px solid #ddd":"1px solid transparent",
                  opacity:disabled?0.25:1, transition:"background 0.12s" }}>
                {dayNum}
              </div>
            );
          })}
        </div>
        <div style={{ ...sf, fontSize:11, color:"#bbb", marginTop:12, textAlign:"center" }}>
          {selDay ? getScheduleHint(localStr(selDay)) : "Lun–Sab aperto · Dom chiuso"}
        </div>
      </div>

      {/* Slot orari */}
      {selDay ? (
        <div style={{ ...wcard({padding:"20px"}) }}>
          <div style={{ ...sf, fontSize:15, fontWeight:700, color:"#222", marginBottom:4 }}>
            Orari disponibili
          </div>
          <div style={{ ...sf, fontSize:12, color:"#999", marginBottom:16 }}>
            {selDay.toLocaleDateString("it-IT",{weekday:"long",day:"numeric",month:"long"})}
          </div>
          {slots.length===0
            ? <div style={{ ...sf, fontSize:13, color:"#999", textAlign:"center", padding:"24px 0" }}>
                Nessuno slot disponibile
              </div>
            : <div style={{ display:"grid", gridTemplateColumns:"repeat(4,1fr)", gap:10 }}>
                {slots.map(({time:t,status})=>{
                  const isFree=status==="free", isSel=selTime===t;
                  const isPast=status==="past", isTaken=status==="taken", isBlocked=status==="blocked";
                  return (
                    <div key={t} onClick={()=>isFree&&setSelTime(t)}
                      className="db-slot-btn"
                      style={{ padding:"11px 4px", textAlign:"center", borderRadius:10,
                        ...sf, fontSize:13, cursor:isFree?"pointer":"not-allowed",
                        background:isSel?"#222":isFree?"#f5f5f5":"#f0f0f0",
                        color:isSel?"#fff":isFree?"#444":"#ccc",
                        textDecoration:isTaken||isBlocked?"line-through":"none",
                        opacity:isPast?0.4:1, fontWeight:isSel?700:400 }}>
                      <div>{t}</div>
                      {isPast&&<div style={{ fontSize:9, color:"#bbb", marginTop:2 }}>scaduto</div>}
                      {isTaken&&<div style={{ fontSize:9, color:"#ccc", marginTop:2 }}>occupato</div>}
                      {isBlocked&&<div style={{ fontSize:9, color:"#ccc", marginTop:2 }}>chiuso</div>}
                    </div>
                  );
                })}
              </div>
          }
          {selDay&&selTime&&(
            <div style={{ marginTop:24 }}>
              <BtnBig yellow onClick={()=>setStep(2)}>Continua →</BtnBig>
            </div>
          )}
        </div>
      ) : (
        !isNarrow && (
          <div style={{ ...wcard({padding:"40px 20px", textAlign:"center", opacity:0.4}) }}>
            <div style={{ fontSize:36, marginBottom:12 }}>📅</div>
            <div style={{ ...sf, fontSize:14, color:"#999" }}>Seleziona un giorno dal calendario</div>
          </div>
        )
      )}
    </div>
  );

  // ── APPOINTMENT CARD (cliente) ────────────────────────────────────────────
  const ApptCard = ({ appt }) => {
    const isPast = appt.data<todayStr()||(appt.data===todayStr()&&toMins(appt.orario)+appt.duration<nowMins());
    const isToday = appt.data===todayStr();
    const isFuture = appt.data>todayStr();
    return (
      <div className="db-card-hover" style={{ background:"#fff", borderRadius:16, overflow:"hidden",
        marginBottom:12, opacity:isPast?0.6:1, border:"1px solid #f0f0f0" }}>
        <div style={{ height:4, background:svcColor }}/>
        <div style={{ padding:"14px 20px", display:"flex", justifyContent:"space-between",
          alignItems:"center", borderBottom:"1px solid #f5f5f5" }}>
          <div style={{ ...sf, fontSize:14, color:"#222", fontWeight:700 }}>{fmtShort(appt.data)}</div>
          <div style={{ ...sf, fontSize:11, fontWeight:700,
            color:isPast?"#bbb":isToday?"#4CAF50":isFuture?"#2196F3":"#bbb" }}>
            {isPast?"✓ Passato":isToday?"● OGGI":"● In arrivo"}
          </div>
        </div>
        <div style={{ padding:"14px 20px", display:"flex", justifyContent:"space-between", alignItems:"center" }}>
          <div>
            <div style={{ ...sf, fontSize:14, color:"#222", fontWeight:700 }}>{appt.servizio}</div>
            <div style={{ ...sf, fontSize:11, color:"#999", marginTop:3 }}>✂ Dino · {appt.duration} min</div>
          </div>
          <div style={{ display:"flex", gap:14 }}>
            {[["Inizio",appt.orario],["Fine",addMins(appt.orario,appt.duration)]].map(([l,v])=>(
              <div key={l} style={{ textAlign:"center" }}>
                <div style={{ ...sf, fontSize:10, color:"#bbb" }}>{l}</div>
                <div style={{ ...sf, fontSize:16, fontWeight:700, color:"#222" }}>{v}</div>
              </div>
            ))}
          </div>
        </div>
        <div style={{ padding:"10px 20px 14px", borderTop:"1px solid #f5f5f5" }}>
          {isPast
            ? <div style={{ ...sf, fontSize:11, color:"#bbb", textAlign:"center",
                padding:"8px", background:"#f9f9f9", borderRadius:8 }}>✓ Appuntamento completato</div>
            : canCancel(appt.data,appt.orario)
              ? confirmCancel===appt.id
                ? <div style={{ display:"flex", gap:8 }}>
                    <button onClick={()=>setConfirmCancel(null)}
                      style={{ flex:1, padding:"10px", background:"transparent", border:"1px solid #ccc",
                        borderRadius:10, ...sf, fontSize:12, color:"#888", cursor:"pointer" }}>No, torna</button>
                    <button onClick={()=>{onCancelAppt(appt.id);setConfirmCancel(null);}}
                      style={{ flex:1, padding:"10px", background:"#e74c3c", color:"#fff",
                        border:"none", borderRadius:10, ...sfb, fontSize:11, cursor:"pointer" }}>Sì, annulla</button>
                  </div>
                : <button onClick={()=>setConfirmCancel(appt.id)}
                    style={{ width:"100%", padding:"10px", background:"transparent",
                      border:"1px solid #e74c3c", color:"#e74c3c", borderRadius:10,
                      ...sf, fontSize:12, cursor:"pointer" }}>Annulla appuntamento</button>
              : <div style={{ ...sf, fontSize:11, color:"#e74c3c", textAlign:"center",
                  padding:"8px", background:"#fff5f5", borderRadius:8 }}>⚠ Non annullabile (meno di 1h)</div>
          }
        </div>
      </div>
    );
  };

  // ── CONTENUTO TAB ─────────────────────────────────────────────────────────
  const contentPad = isNarrow ? "16px 16px 90px" : "32px";

  const TabContent = () => {
    /* ── HOME ── */
    if(tab==="home") return (
      <div style={{ padding:contentPad }}>
        {loggedUser&&<div style={{ ...sf, fontSize:14, color:"#555", marginBottom:20 }}>
          Ciao, <span style={{ color:"#FFD700", fontWeight:700 }}>{loggedUser.nome}</span> 👋
        </div>}

        {myAppts.length>0 ? (
          <div style={{ display:isNarrow?"block":"grid",
            gridTemplateColumns:isNarrow?"1fr":"1fr 380px", gap:28, alignItems:"start" }}>
            {/* Lista appuntamenti */}
            <div>
              <SLabel>I TUOI APPUNTAMENTI</SLabel>
              {myAppts.map(appt=><ApptCard key={appt.id} appt={appt}/>)}
            </div>
            {/* Sidebar CTA — desktop only */}
            {!isNarrow && (
              <div>
                <div style={{ background:"linear-gradient(135deg,#1a1500,#2a2000)",
                  border:"1px solid #2a2000", borderRadius:16, padding:"28px",
                  position:"relative", overflow:"hidden" }}>
                  <div style={{ position:"absolute", right:16, top:12, fontSize:64, opacity:0.06 }}>✂</div>
                  <div style={{ ...sfb, fontSize:18, color:"#FFD700", marginBottom:8 }}>Prenota ancora</div>
                  <div style={{ ...sf, fontSize:13, color:"#666", marginBottom:20, lineHeight:1.6 }}>
                    Hai un appuntamento in scadenza? Pianifica il prossimo con Dino.
                  </div>
                  <BtnBig yellow onClick={()=>goTab("book")}>PRENOTA ORA ✂</BtnBig>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div style={{ background:"linear-gradient(135deg,#1a1500,#2a2000)",
            border:"1px solid #2a2000", borderRadius:16, padding:"40px 32px",
            maxWidth:isNarrow?undefined:600, position:"relative", overflow:"hidden" }}>
            <div style={{ position:"absolute", right:24, top:16, fontSize:80, opacity:0.06 }}>✂</div>
            <div style={{ ...sfb, fontSize:24, color:"#FFD700", marginBottom:10 }}>Nessun appuntamento</div>
            <div style={{ ...sf, fontSize:14, color:"#666", lineHeight:1.7, marginBottom:28 }}>
              Prenota il tuo prossimo taglio con Dino. <br/>Veloce, semplice, online.
            </div>
            <div style={{ maxWidth:280 }}>
              <BtnBig yellow onClick={()=>goTab("book")}>PRENOTA ORA ✂</BtnBig>
            </div>
          </div>
        )}

        {/* CTA mobile se tutti passati */}
        {isNarrow && myAppts.length>0 &&
          myAppts.filter(a=>a.data>todayStr()||(a.data===todayStr()&&toMins(a.orario)+a.duration>nowMins())).length===0 && (
          <div style={{ marginTop:16 }}>
            <BtnBig yellow onClick={()=>goTab("book")}>PRENOTA UN NUOVO APPUNTAMENTO ✂</BtnBig>
          </div>
        )}
      </div>
    );

    /* ── PRENOTA ── */
    if(tab==="book") return (
      <div style={{ padding:isNarrow?"0 0 90px":0 }}>
        {/* Pulsante indietro desktop */}
        {!isNarrow && step>0 && (
          <button onClick={()=>setStep(s=>s-1)}
            style={{ background:"none", border:"none", color:"#FFD700", ...sfb,
              fontSize:13, cursor:"pointer", padding:"0 0 20px", display:"flex", alignItems:"center", gap:6 }}>
            ‹ Indietro
          </button>
        )}
        {!isNarrow && <StepBar/>}
        {isNarrow && <div style={{ padding:"0 16px" }}><StepBar/></div>}

        {/* Conflict warning */}
        {bookingConflict!=null&&(
          <div style={{ margin:isNarrow?"0 16px 16px":"0 0 20px",
            background:"#1a0000", border:"1px solid #e74c3c", borderRadius:12,
            padding:"14px 18px", display:"flex", gap:10, alignItems:"center" }}>
            <span style={{ fontSize:18 }}>⚠️</span>
            <div style={{ ...sf, fontSize:13, color:"#ff6b6b", lineHeight:1.5 }}>
              {bookingConflict==="past"  && "Non puoi prenotare uno slot nel passato o entro 30 minuti dall'orario corrente."}
              {bookingConflict==="limit" && `Hai raggiunto il limite di ${MAX_FUTURE_APPTS} appuntamenti futuri.`}
              {bookingConflict==="busy"  && "Sistema momentaneamente occupato. Riprova tra qualche secondo."}
              {(bookingConflict==="taken"||bookingConflict==null) && "Lo slot è stato appena prenotato. Seleziona un nuovo orario."}
            </div>
          </div>
        )}

        {/* Step 0: Scelta servizio */}
        {step===0 && (
          <div style={{ padding:isNarrow?"0 16px":"0" }}>
            <SLabel>SCEGLI IL SERVIZIO</SLabel>
            <div style={{ display:"grid", gridTemplateColumns:isNarrow?"1fr":"repeat(auto-fill,minmax(320px,1fr))", gap:12 }}>
              {services.map(s=>(
                <div key={s.id} onClick={()=>{setSelSvc(s);setStep(1);}}
                  className="db-card-hover"
                  style={{ ...wcard({padding:"20px", cursor:"pointer", overflow:"hidden", position:"relative",
                    border:"1px solid #f0f0f0" }) }}>
                  <div style={{ position:"absolute", top:0, left:0, bottom:0, width:4, background:svcColor }}/>
                  <div style={{ paddingLeft:12 }}>
                    <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:12 }}>
                      <div style={{ ...sf, fontSize:16, fontWeight:700, color:"#222" }}>{s.name}</div>
                      <div style={{ display:"flex", gap:8 }}>
                        <span style={{ ...sf, fontSize:11, padding:"4px 10px", background:"#f0f0f0", borderRadius:20, color:"#666" }}>⏱ {s.duration}min</span>
                        <span style={{ ...sf, fontSize:11, padding:"4px 10px", background:"#FFD700", borderRadius:20, color:"#000", fontWeight:700 }}>{s.price}</span>
                      </div>
                    </div>
                    <div style={{ display:"flex", alignItems:"center", gap:10, padding:"10px 14px",
                      background:"#f9f9f9", borderRadius:10 }}>
                      <div style={{ width:34, height:34, borderRadius:"50%", background:"#222",
                        display:"flex", alignItems:"center", justifyContent:"center", fontSize:16 }}>🧑</div>
                      <div style={{ ...sf, fontSize:13, color:"#222", fontWeight:700 }}>DINO</div>
                      <div style={{ marginLeft:"auto", ...sf, fontSize:11, color:"#4CAF50",
                        fontWeight:700, background:"#e8f5e9", padding:"3px 10px", borderRadius:20 }}>● Disponibile</div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Step 1: Calendario + Slot */}
        {step===1 && (
          <div style={{ padding:isNarrow?"0 16px":"0" }}>
            <CalendarAndSlots/>
            {isNarrow && selDay && selTime && (
              <StickyBtn onClick={()=>setStep(2)}>CONTINUA →</StickyBtn>
            )}
            {!isNarrow && selDay && selTime && (
              <div style={{ marginTop:20, maxWidth:260 }}>
                <BtnBig yellow onClick={()=>setStep(2)}>Continua →</BtnBig>
              </div>
            )}
          </div>
        )}

        {/* Step 2: Dati */}
        {step===2 && (
          <div style={{ padding:isNarrow?"0 16px":"0", maxWidth:520 }}>
            <div style={{ ...wcard({padding:"28px"}) }}>
              <div style={{ ...sf, fontSize:16, fontWeight:700, color:"#222", marginBottom:6 }}>I tuoi dati</div>
              {loggedUser&&<div style={{ ...sf, fontSize:12, color:"#4CAF50", marginBottom:20 }}>
                ✓ Precompilati dal tuo account
              </div>}
              <div style={{ display:"grid", gridTemplateColumns:isNarrow?"1fr":"1fr 1fr", gap:16, marginBottom:16 }}>
                {[{k:"nome",l:"Nome",t:"text",ph:"Mario"},{k:"cognome",l:"Cognome",t:"text",ph:"Verdi"}].map(f2=>(
                  <div key={f2.k}>
                    <div style={{ ...sf, fontSize:12, color:"#555", fontWeight:600, marginBottom:6 }}>{f2.l}</div>
                    <input type={f2.t} value={form[f2.k]} placeholder={f2.ph}
                      onChange={e=>{setForm(p=>({...p,[f2.k]:e.target.value}));setErrors(p=>({...p,[f2.k]:""}));}}
                      style={{ width:"100%", padding:"12px 14px", borderRadius:10, ...sf, fontSize:14,
                        color:"#222", outline:"none", boxSizing:"border-box",
                        border:errors[f2.k]?"2px solid #e74c3c":"2px solid #eee",
                        background:errors[f2.k]?"#fff9f9":"#fff" }}/>
                    {errors[f2.k]&&<div style={{ ...sf, fontSize:11, color:"#e74c3c", marginTop:3 }}>⚠ {errors[f2.k]}</div>}
                  </div>
                ))}
              </div>
              <div>
                <div style={{ ...sf, fontSize:12, color:"#555", fontWeight:600, marginBottom:6 }}>Telefono</div>
                <input type="tel" value={form.telefono} placeholder="3331234567"
                  onChange={e=>{setForm(p=>({...p,telefono:e.target.value}));setErrors(p=>({...p,telefono:""}));}}
                  style={{ width:"100%", padding:"12px 14px", borderRadius:10, ...sf, fontSize:14,
                    color:"#222", outline:"none", boxSizing:"border-box",
                    border:errors.telefono?"2px solid #e74c3c":"2px solid #eee", background:"#fff" }}/>
                {errors.telefono&&<div style={{ ...sf, fontSize:11, color:"#e74c3c", marginTop:3 }}>⚠ {errors.telefono}</div>}
              </div>
              <div style={{ marginTop:24 }}>
                <BtnBig yellow onClick={()=>{if(validateForm())setStep(3);}}>Continua →</BtnBig>
              </div>
            </div>
          </div>
        )}

        {/* Step 3: Conferma */}
        {step===3 && (
          <div style={{ padding:isNarrow?"0 16px":"0", maxWidth:520 }}>
            <div style={{ ...wcard({padding:"28px"}) }}>
              <div style={{ ...sf, fontSize:16, fontWeight:700, color:"#222", marginBottom:14 }}>Riepilogo prenotazione</div>
              <div style={{ height:3, background:svcColor, borderRadius:2, marginBottom:20 }}/>
              {[["✂ Servizio",selSvc?.name],["💰 Prezzo",selSvc?.price],["⏱ Durata",selSvc?.duration+" minuti"],
                ["📅 Data",fmtLong(localStr(selDay))],["🕐 Inizio",selTime],
                ["🕑 Fine",selSvc&&selTime?addMins(selTime,selSvc.duration):"—"],
                ["🧑 Barbiere","Dino"],["👤 Nome",form.nome+" "+form.cognome],["📞 Telefono",form.telefono],
              ].map(([k,v])=>(
                <div key={k} style={{ display:"flex", justifyContent:"space-between",
                  padding:"10px 0", borderBottom:"1px solid #f5f5f5" }}>
                  <span style={{ ...sf, fontSize:12, color:"#aaa" }}>{k}</span>
                  <span style={{ ...sf, fontSize:14, color:"#222", fontWeight:600, textAlign:"right",
                    maxWidth:"60%" }}>{v}</span>
                </div>
              ))}
              <div style={{ marginTop:24, display:"flex", flexDirection:"column", gap:12 }}>
                <button onClick={handleConfirm}
                  style={{ width:"100%", padding:"16px", background:"#4CAF50", color:"#fff",
                    border:"none", borderRadius:12, ...sfb, fontSize:14, letterSpacing:"0.05em", cursor:"pointer" }}>
                  CONFERMA PRENOTAZIONE ✓
                </button>
                <button onClick={()=>setStep(2)}
                  style={{ width:"100%", padding:"14px", background:"transparent", color:"#666",
                    border:"2px solid #eee", borderRadius:12, ...sfb, fontSize:13, cursor:"pointer" }}>
                  ← Modifica
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );

    /* ── NOTIFICHE ── */
    if(tab==="notifications") return (
      <div style={{ padding:contentPad }}>
        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:20 }}>
          <SLabel>NOTIFICHE</SLabel>
          {clientNotifs.length>0&&(
            <button onClick={()=>setClientNotifs([])}
              style={{ ...sf, fontSize:12, color:"#e74c3c", background:"none", border:"none", cursor:"pointer" }}>
              Elimina tutte
            </button>
          )}
        </div>
        {clientNotifs.length===0
          ? <div style={{ ...wcard({padding:"40px", textAlign:"center"}) }}>
              <div style={{ fontSize:36, marginBottom:12 }}>🔔</div>
              <div style={{ ...sf, fontSize:14, color:"#999" }}>Nessuna notifica</div>
            </div>
          : clientNotifs.map(n=>(
            <div key={n.id}
              style={{ background:n.read?"#0d0d0d":"#111", border:n.read?"1px solid #141414":"1px solid #2a2000",
                borderRadius:14, padding:"16px 18px", marginBottom:10,
                display:"flex", gap:12, alignItems:"flex-start" }}>
              <div onClick={()=>setClientNotifs(p=>p.map(x=>x.id===n.id?{...x,read:true}:x))}
                style={{ width:10, height:10, borderRadius:"50%", marginTop:4,
                  background:n.read?"transparent":"#FFD700",
                  border:n.read?"1px solid #222":"none", flexShrink:0, cursor:"pointer" }}/>
              <div style={{ flex:1 }} onClick={()=>setClientNotifs(p=>p.map(x=>x.id===n.id?{...x,read:true}:x))}>
                <div style={{ ...sf, fontSize:13, color:n.read?"#555":"#fff", lineHeight:1.6 }}>{n.text}</div>
                <div style={{ ...sf, fontSize:11, color:"#444", marginTop:5 }}>{n.time}</div>
              </div>
              <button onClick={()=>setClientNotifs(p=>p.filter(x=>x.id!==n.id))}
                style={{ background:"none", border:"none", color:"#333", cursor:"pointer",
                  fontSize:16, padding:"0 4px", flexShrink:0 }}>✕</button>
            </div>
          ))
        }
      </div>
    );

    /* ── CONTATTI ── */
    if(tab==="contacts") return (
      <div style={{ padding:contentPad }}>
        <div style={{ display:isNarrow?"block":"grid", gridTemplateColumns:"1fr 1fr", gap:24 }}>
          {/* Info card */}
          <div style={{ background:"#111", border:"1px solid #1e1e1e", borderRadius:20, overflow:"hidden" }}>
            <div style={{ padding:"28px 28px 20px", textAlign:"center", borderBottom:"1px solid #1e1e1e" }}>
              <div style={{ ...sfb, fontSize:22, color:"#FFD700", letterSpacing:"0.1em" }}>DINO BARBER</div>
            </div>
            {/* Telefono - solo numero, niente pulsante chiamata */}
            <div style={{ textAlign:"center", padding:"16px 28px", borderBottom:"1px solid #1e1e1e" }}>
              <div style={{ ...sf, fontSize:14, color:"#555" }}>
                📞 <span style={{ color:"#aaa", fontWeight:600 }}>{SHOP_PHONE}</span>
              </div>
            </div>
            {/* Orari */}
            <div style={{ padding:"16px 28px 8px" }}>
              <div style={{ ...sfb, fontSize:15, color:"#fff", textAlign:"center", marginBottom:16 }}>
                Orari di apertura
              </div>
              {[
                {g:"Lunedì",   dow:1, slots:[["09:30","13:35"],["15:30","20:10"]]},
                {g:"Martedì",  dow:2, slots:[["11:00","13:20"],["15:30","20:10"]]},
                {g:"Mercoledì",dow:3, slots:[["11:00","13:20"],["15:30","20:10"]]},
                {g:"Giovedì",  dow:4, slots:[["09:30","13:35"],["15:30","20:10"]]},
                {g:"Venerdì",  dow:5, slots:[["09:30","13:35"],["15:30","20:10"]]},
                {g:"Sabato",   dow:6, slots:[["09:30","13:00"]]},
                {g:"Domenica", dow:0, slots:null},
              ].map(({g,dow,slots:sh},i,arr)=>{
                const isT = new Date().getDay()===dow && dow!==0;
                return (
                  <div key={g} style={{ display:"flex", justifyContent:"space-between", alignItems:"center",
                    padding:"12px 0", background:isT?"#1a1500":"transparent",
                    paddingLeft:isT?12:0, paddingRight:isT?12:0, borderRadius:isT?8:0,
                    borderBottom:i<arr.length-1?"1px solid #1a1a1a":"none", marginBottom:2 }}>
                    <span style={{ ...sf, fontSize:14, color:isT?"#FFD700":dow===0?"#333":"#888",
                      fontWeight:isT?700:400, minWidth:90 }}>{g}</span>
                    {sh
                      ? <div style={{ textAlign:"right" }}>
                          {sh.map(([a,b],si)=>(
                            <div key={si} style={{ ...sf, fontSize:13, color:isT?"#FFD700":"#555", lineHeight:1.8 }}>
                              {a} – {b}
                            </div>
                          ))}
                        </div>
                      : <span style={{ ...sf, fontSize:12, color:"#333", letterSpacing:"0.08em" }}>CHIUSO</span>
                    }
                  </div>
                );
              })}
            </div>
            <div style={{ height:20 }}/>
          </div>

          {/* Right col desktop: info aggiuntive */}
          {!isNarrow && (
            <div>
              <div style={{ background:"#111", border:"1px solid #1e1e1e", borderRadius:20, padding:"28px" }}>
                <div style={{ ...sfb, fontSize:15, color:"#fff", marginBottom:16 }}>📞 Contatti</div>
                <div style={{ ...sf, fontSize:14, color:"#555", lineHeight:1.9 }}>
                  Per informazioni puoi contattarci al numero:
                </div>
                <div style={{ marginTop:16, padding:"14px 24px", background:"#0a0a0a",
                  border:"1px solid #1e1e1e", borderRadius:12, textAlign:"center",
                  ...sfb, fontSize:16, color:"#FFD700", letterSpacing:"0.06em" }}>
                  📞 {SHOP_PHONE}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    );

    /* ── OPZIONI ── */
    if(tab==="options"&&!optView) return (
      <div style={{ padding:contentPad }}>
        <div style={{ maxWidth:560 }}>
          {/* Profile card */}
          {loggedUser && (
            <div style={{ ...wcard({padding:"24px", marginBottom:24,
              display:"flex", alignItems:"center", gap:16 }) }}>
              <div style={{ width:52, height:52, borderRadius:"50%", background:"#222",
                display:"flex", alignItems:"center", justifyContent:"center", fontSize:24 }}>👤</div>
              <div style={{ flex:1 }}>
                <div style={{ ...sf, fontSize:16, color:"#222", fontWeight:700 }}>
                  {loggedUser.nome} {loggedUser.cognome}
                </div>
                <div style={{ ...sf, fontSize:12, color:"#999", marginTop:3 }}>{loggedUser.email}</div>
                <div style={{ ...sf, fontSize:12, color:"#999" }}>{loggedUser.telefono}</div>
              </div>
            </div>
          )}

          {/* Menu items */}
          {[
            { label:"I miei appuntamenti",
              sub:(()=>{ const f=myAppts.filter(a=>a.data>=todayStr()).length;
                return f===0?"Nessun appuntamento futuro":f===1?"1 appuntamento in arrivo":`${f} appuntamenti in arrivo`; })(),
              action:()=>setOptView("appointments") },
            { label:"Impostazioni notifiche", sub:"Promemoria e avvisi", action:()=>setOptView("notifications") }
          ].map((o,i)=>(
            <div key={i} onClick={o.action} className="db-card-hover"
              style={{ ...wcard({padding:"18px 20px", marginBottom:12, display:"flex",
                justifyContent:"space-between", alignItems:"center", cursor:"pointer",
                border:"1px solid #f0f0f0"}) }}>
              <div>
                <div style={{ ...sf, fontSize:14, color:"#222", fontWeight:600 }}>{o.label}</div>
                <div style={{ ...sf, fontSize:12, color:"#999", marginTop:3 }}>{o.sub}</div>
              </div>
              <span style={{ color:"#ccc", fontSize:20 }}>›</span>
            </div>
          ))}

          <div onClick={onLogout} className="db-card-hover"
            style={{ ...wcard({padding:"16px", textAlign:"center", cursor:"pointer",
              marginTop:8, border:"1px solid #f0f0f0"}) }}>
            <span style={{ ...sf, fontSize:14, color:"#e74c3c", fontWeight:700 }}>Esci dall'account</span>
          </div>
          <div onClick={()=>{
            if(window.confirm("Cancellare tutti i dati dell'app?")) {
              localStorage.removeItem(SESSION_LS); localStorage.removeItem("dino:adminHash");
              window.location.reload();
            }
          }} style={{ ...wcard({padding:"13px", textAlign:"center", cursor:"pointer",
            marginTop:8, border:"1px solid #f5f5f5"}) }}>
            <span style={{ ...sf, fontSize:12, color:"#ccc" }}>⚠ Reimposta app (cancella dati)</span>
          </div>
        </div>
      </div>
    );

    if(tab==="options"&&optView==="appointments") return (
      <div style={{ padding:contentPad }}>
        <SLabel>I MIEI APPUNTAMENTI</SLabel>
        {myAppts.length===0
          ? <div style={{ ...wcard({padding:"40px", textAlign:"center"}) }}>
              <div style={{ fontSize:36, marginBottom:12 }}>📅</div>
              <div style={{ ...sf, fontSize:14, color:"#999", marginBottom:20 }}>Nessun appuntamento</div>
              <div style={{ maxWidth:200, margin:"0 auto" }}>
                <BtnBig yellow onClick={()=>goTab("book")}>Prenota ora</BtnBig>
              </div>
            </div>
          : myAppts.map(appt=><ApptCard key={appt.id} appt={appt}/>)
        }
      </div>
    );

    if(tab==="options"&&optView==="notifications") return (
      <div style={{ padding:contentPad }}>
        <SLabel>IMPOSTAZIONI NOTIFICHE</SLabel>
        <div style={{ ...wcard({padding:"4px 20px", maxWidth:480}) }}>
          {[{k:"promemoria",label:"Promemoria appuntamento",desc:"Avviso 1 ora prima"},
            {k:"conferma",label:"Conferma prenotazione",desc:"Avviso alla conferma"},
            {k:"cancellazione",label:"Cancellazione",desc:"Avviso in caso di cancellazione"}
          ].map(item=>(
            <div key={item.k} style={{ display:"flex", justifyContent:"space-between",
              alignItems:"center", padding:"16px 0", borderBottom:"1px solid #f5f5f5" }}>
              <div>
                <div style={{ ...sf, fontSize:14, color:"#222", fontWeight:600 }}>{item.label}</div>
                <div style={{ ...sf, fontSize:12, color:"#999", marginTop:3 }}>{item.desc}</div>
              </div>
              <Toggle on={notifPrefs[item.k]} toggle={()=>setNotifPrefs(p=>({...p,[item.k]:!p[item.k]}))}/>
            </div>
          ))}
        </div>
      </div>
    );

    return null;
  };

  // ── RENDER ────────────────────────────────────────────────────────────────
  return (
    <WebLayout syncStatus={syncStatus}>
      {isNarrow ? <MobileHeader/> : <DesktopHeader/>}

      <main style={{ maxWidth:isNarrow?undefined:1100, margin:"0 auto",
        padding:isNarrow?0:"32px 32px 60px" }}>
        <TabContent/>
      </main>

      {isNarrow && <MobileBottomNav/>}
    </WebLayout>
  );
}


// ─── DEBOUNCE HOOK ────────────────────────────────────────────────────────────
function useDebounce(value, delay=300) {
  const [dv, setDv] = useState(value);
  useEffect(()=>{ const t=setTimeout(()=>setDv(value),delay); return ()=>clearTimeout(t); },[value,delay]);
  return dv;
}


// ─── ADMIN PANEL ──────────────────────────────────────────────────────────────
// Desktop: header sticky + sidebar sinistra 220px + contenuto centrato max 900px
// Mobile:  header compatto + tab-bar orizzontale scrollabile + contenuto full-width
function AdminPanel({ allAppts, setAllAppts, apptsByDate, services, setServices,
                      blocked, setBlocked, notifs, setNotifs, users, pendingUsers,
                      onApprove, onReject, onLogout, tick, adminPopup, setAdminPopup, syncStatus,
                      dbSnapshot, onRestoreDb }) {
  const [tab,setTab]=useState("dashboard");
  const [editAppt,setEditAppt]=useState(null);
  const [editSvc,setEditSvc]=useState(null);
  const [addAppt,setAddAppt]=useState(false);
  const [clientView,setClientView]=useState(null);
  const [blockDay,setBlockDay]=useState(todayStr());
  const [searchQ,setSearchQ]=useState("");
  const [clientPage,setClientPage]=useState(0);
  const CLIENT_PAGE_SIZE=20;

  const { isMobile, isTablet } = useBreakpoint();
  const isNarrow = isMobile || isTablet;

  const debouncedSearch = useDebounce(searchQ, 250);
  const unread = useMemo(()=>notifs.filter(n=>!n.read).length,[notifs]);
  const today  = todayStr();
  const pendingCount = pendingUsers.length;

  const clientMap = useMemo(()=>{
    const m=new Map();
    allAppts.forEach(a=>{
      if(!m.has(a.telefono)) m.set(a.telefono,{nome:a.nome,cognome:a.cognome,telefono:a.telefono,email:a.userEmail,appts:[]});
      m.get(a.telefono).appts.push(a);
    });
    users.forEach(u=>{
      const existing=[...m.values()].find(c=>c.email===u.email);
      if(!existing) m.set(u.telefono,{nome:u.nome,cognome:u.cognome,telefono:u.telefono,email:u.email,appts:[]});
    });
    return [...m.values()].sort((a,b)=>a.nome.localeCompare(b.nome,"it"));
  },[allAppts,users]);

  const todayAppts = useMemo(()=>
    (apptsByDate.get(today)||[]).slice().sort((a,b)=>a.orario.localeCompare(b.orario))
  ,[apptsByDate,today]);

  const weekRevenue = useMemo(()=>{
    const now=new Date(); const day=now.getDay()||7;
    const wk=new Date(now); wk.setDate(now.getDate()-day+1); wk.setHours(0,0,0,0);
    const wkStr=localStr(wk);
    return allAppts.filter(a=>a.data>=wkStr).reduce((s,a)=>{
      const svc=services.find(x=>x.name===a.servizio);
      return s+parseFloat((svc?.price||"€0,00").replace("€","").replace(",",".").trim());
    },0);
  },[allAppts,services,tick]); // eslint-disable-line

  const nextAppt = useMemo(()=>todayAppts.find(a=>toMins(a.orario)>nowMins()),[todayAppts,tick]); // eslint-disable-line

  const filteredClients = useMemo(()=>{
    if(!debouncedSearch) return clientMap;
    const q=debouncedSearch.toLowerCase();
    return clientMap.filter(c=>`${c.nome} ${c.cognome}`.toLowerCase().includes(q)||c.telefono.includes(q));
  },[clientMap,debouncedSearch]);

  useEffect(()=>setClientPage(0),[debouncedSearch]);
  const visibleClients=filteredClients.slice(0,(clientPage+1)*CLIENT_PAGE_SIZE);
  const hasMoreClients=visibleClients.length<filteredClients.length;
  const visibleNotifs=useMemo(()=>notifs.slice(0,50),[notifs]);
  const hiddenNotifCount=notifs.length-visibleNotifs.length;

  const TABS=[
    {id:"dashboard",icon:"📊",label:"Dashboard"},
    {id:"calendar", icon:"📅",label:"Calendario"},
    {id:"clients",  icon:"👥",label:"Clienti"},
    {id:"slots",    icon:"🚫",label:"Orari"},
    {id:"services", icon:"✂", label:"Servizi",badge:pendingCount},
    {id:"notif",    icon:"🔔",label:"Notifiche"},
    {id:"backup",   icon:"💾",label:"Backup"},
  ];

  // ── ADMIN HEADER ──────────────────────────────────────────────────────────
  const AdminHeader = () => (
    <header style={{ position:"sticky", top:0, zIndex:200,
      background:"rgba(10,10,10,0.98)", backdropFilter:"blur(12px)",
      borderBottom:"1px solid #1a1a1a" }}>
      <div style={{ maxWidth:isNarrow?undefined:1200, margin:"0 auto",
        padding:isNarrow?"0 16px":"0 32px",
        display:"flex", alignItems:"center", height:60, gap:16 }}>
        {/* Logo + badge */}
        <div style={{ display:"flex", alignItems:"center", gap:12, flexShrink:0 }}>
          <div style={{ ...sfb, fontSize:isNarrow?14:16, color:"#FFD700", letterSpacing:"0.12em" }}>
            ✂ DINO BARBER
          </div>
          <div style={{ background:"#FFD700", color:"#000", borderRadius:6,
            ...sf, fontSize:10, padding:"3px 8px", fontWeight:700, letterSpacing:"0.1em" }}>
            ADMIN
          </div>
        </div>
        {/* Date — desktop only */}
        {!isNarrow && (
          <div style={{ ...sf, fontSize:13, color:"#444", flex:1 }}>
            {new Date().toLocaleDateString("it-IT",{weekday:"long",day:"numeric",month:"long"})}
          </div>
        )}
        <div style={{ marginLeft:"auto", display:"flex", gap:10, alignItems:"center" }}>
          <button onClick={()=>setAddAppt(true)}
            style={{ background:"#FFD700", border:"none", borderRadius:8, color:"#000",
              ...sfb, fontSize:12, padding:"8px 16px", cursor:"pointer",
              display:"flex", alignItems:"center", gap:6 }}>
            + {isNarrow?"":"Aggiungi"}
          </button>
          <button onClick={onLogout}
            style={{ ...sf, fontSize:12, color:"#555", background:"none",
              border:"1px solid #222", borderRadius:8, padding:"8px 14px", cursor:"pointer" }}>
            {isNarrow?"✕":"Esci"}
          </button>
        </div>
      </div>
    </header>
  );

  // ── DESKTOP SIDEBAR ───────────────────────────────────────────────────────
  const Sidebar = () => (
    <aside style={{ width:220, flexShrink:0, borderRight:"1px solid #1a1a1a",
      background:"#080808", minHeight:"calc(100vh - 60px)",
      position:"sticky", top:60, alignSelf:"flex-start",
      height:"calc(100vh - 60px)", overflowY:"auto" }}>
      <div style={{ padding:"20px 12px" }}>
        {TABS.map(t=>(
          <button key={t.id} onClick={()=>setTab(t.id)}
            className={`db-nav-btn${tab===t.id?" active":""}`}
            style={{ width:"100%", display:"flex", alignItems:"center", gap:12,
              padding:"11px 16px", borderRadius:10, cursor:"pointer",
              background:tab===t.id?"rgba(255,215,0,0.07)":"none", border:"none",
              color:tab===t.id?"#FFD700":"#444", ...sf, fontSize:14,
              fontWeight:tab===t.id?700:400, textAlign:"left", marginBottom:4,
              borderLeft:tab===t.id?"3px solid #FFD700":"3px solid transparent",
              position:"relative" }}>
            <span style={{ fontSize:16 }}>{t.icon}</span>
            {t.label}
            {t.id==="notif"&&unread>0&&(
              <span style={{ marginLeft:"auto", background:"#e74c3c", color:"#fff",
                borderRadius:10, padding:"1px 6px", ...sf, fontSize:10, fontWeight:700 }}>
                {unread}
              </span>
            )}
            {t.badge>0&&t.id!=="notif"&&(
              <span style={{ marginLeft:"auto", background:"#e74c3c", color:"#fff",
                borderRadius:10, padding:"1px 6px", ...sf, fontSize:10, fontWeight:700 }}>
                {t.badge}
              </span>
            )}
          </button>
        ))}
      </div>
    </aside>
  );

  // ── MOBILE TAB BAR ────────────────────────────────────────────────────────
  const MobileTabBar = () => (
    <div style={{ display:"flex", background:"#0a0a0a", borderBottom:"1px solid #1a1a1a",
      overflowX:"auto", scrollbarWidth:"none", WebkitOverflowScrolling:"touch" }}>
      <style>{`.admin-tabs::-webkit-scrollbar{display:none}`}</style>
      {TABS.map(t=>(
        <button key={t.id} onClick={()=>setTab(t.id)}
          style={{ flexShrink:0, padding:"10px 14px", background:"none", cursor:"pointer",
            border:"none", borderBottom:tab===t.id?"2px solid #FFD700":"2px solid transparent",
            color:tab===t.id?"#FFD700":"#444", ...sf, fontSize:12,
            whiteSpace:"nowrap", position:"relative", display:"flex", alignItems:"center", gap:5 }}>
          {t.icon} {t.label}
          {t.id==="notif"&&unread>0&&(
            <span style={{ background:"#e74c3c", color:"#fff", borderRadius:"50%",
              width:16, height:16, display:"flex", alignItems:"center", justifyContent:"center",
              ...sf, fontSize:9, fontWeight:700 }}>{unread}</span>
          )}
          {t.badge>0&&t.id!=="notif"&&(
            <span style={{ background:"#e74c3c", color:"#fff", borderRadius:"50%",
              width:16, height:16, display:"flex", alignItems:"center", justifyContent:"center",
              ...sf, fontSize:9, fontWeight:700 }}>{t.badge}</span>
          )}
        </button>
      ))}
    </div>
  );

  const padded = { padding:isNarrow?"14px":"28px" };

  // ── TAB CONTENT ───────────────────────────────────────────────────────────
  const Content = () => {

    /* ── DASHBOARD ── */
    if(tab==="dashboard") return (
      <div style={padded}>
        {/* Stats row — più spaziose su desktop */}
        <div style={{ display:"grid", gridTemplateColumns:isNarrow?"1fr 1fr 1fr":"repeat(3,1fr)",
          gap:isNarrow?10:16, marginBottom:24 }}>
          {[
            {val:todayAppts.length,label:"Oggi",sub:"appuntamenti",col:"#FFD700"},
            {val:"€"+weekRevenue.toFixed(0),label:"Settimana",sub:"incasso",col:"#4CAF50"},
            {val:clientMap.length,label:"Clienti",sub:"totali",col:"#2196F3"},
          ].map(s=>(
            <div key={s.label} style={{ background:"#111", border:"1px solid #1e1e1e",
              borderRadius:16, padding:isNarrow?"14px 12px":"20px 24px" }}>
              <div style={{ ...sfb, fontSize:isNarrow?22:32, color:s.col }}>{s.val}</div>
              <div style={{ ...sf, fontSize:isNarrow?9:11, color:"#555",
                textTransform:"uppercase", letterSpacing:"0.1em", marginTop:4 }}>{s.label}</div>
              <div style={{ ...sf, fontSize:isNarrow?9:11, color:"#333" }}>{s.sub}</div>
            </div>
          ))}
        </div>

        {/* Prossimo appuntamento */}
        {nextAppt && (
          <div style={{ background:"linear-gradient(135deg,#1a1500,#2a2000)",
            border:"1px solid #3a2a00", borderRadius:16, padding:isNarrow?"16px":"24px",
            marginBottom:24 }}>
            <div style={{ ...sf, fontSize:11, color:"#FFD700", letterSpacing:"0.2em", marginBottom:10 }}>
              ⏭ PROSSIMO APPUNTAMENTO
            </div>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center" }}>
              <div>
                <div style={{ ...sf, fontSize:isNarrow?16:20, color:"#fff", fontWeight:700 }}>
                  {nextAppt.nome} {nextAppt.cognome}
                </div>
                <div style={{ ...sf, fontSize:13, color:"#666", marginTop:4 }}>{nextAppt.servizio}</div>
              </div>
              <div style={{ textAlign:"right" }}>
                <div style={{ ...sfb, fontSize:isNarrow?24:32, color:"#FFD700" }}>{nextAppt.orario}</div>
                <div style={{ ...sf, fontSize:12, color:"#444" }}>→ {addMins(nextAppt.orario,nextAppt.duration)}</div>
              </div>
            </div>
          </div>
        )}

        {/* Today's list — desktop: 2 col se abbastanza slot */}
        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:14 }}>
          <SLabel>APPUNTAMENTI DI OGGI</SLabel>
          <div style={{ ...sf, fontSize:11, color:"#555" }}>{todayAppts.length} totali</div>
        </div>

        {/* Timeline */}
        {todayAppts.length>0 && (
          <div style={{ background:"#111", border:"1px solid #1e1e1e", borderRadius:14,
            padding:"16px", marginBottom:16, overflowX:"auto" }}>
            <div style={{ ...sf, fontSize:10, color:"#555", marginBottom:10, letterSpacing:"0.2em" }}>
              TIMELINE OGGI
            </div>
            <div style={{ position:"relative", height:36, minWidth:400 }}>
              {[9,11,13,15,17,19].map(h=>(
                <div key={h} style={{ position:"absolute", left:`${(h-9)/(11)*100}%`,
                  top:0, bottom:0, borderLeft:"1px solid #1e1e1e",
                  display:"flex", alignItems:"flex-end", paddingBottom:3 }}>
                  <span style={{ ...sf, fontSize:9, color:"#333", marginLeft:3 }}>{h}:00</span>
                </div>
              ))}
              {todayAppts.map(a=>{
                const start=toMins(a.orario), end=start+(a.duration||35);
                const left=(start-9*60)/(11*60)*100, width=(a.duration||35)/(11*60)*100;
                return (
                  <div key={a.id} title={`${a.nome} ${a.cognome} – ${a.servizio}`}
                    style={{ position:"absolute", top:6, left:`${left}%`, width:`${width}%`,
                      height:22, borderRadius:5, background:svcColor,
                      display:"flex", alignItems:"center", paddingLeft:5, overflow:"hidden" }}>
                    <span style={{ ...sf, fontSize:9, color:"#000", fontWeight:700, whiteSpace:"nowrap" }}>
                      {a.orario}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div style={{ display:"grid",
          gridTemplateColumns:isNarrow?"1fr":todayAppts.length>3?"1fr 1fr":"1fr",
          gap:isNarrow?0:12 }}>
          {todayAppts.length===0
            ? <div style={{ background:"#111", border:"1px solid #1e1e1e", borderRadius:14,
                padding:"28px", textAlign:"center", ...sf, fontSize:13, color:"#333" }}>
                Nessun appuntamento oggi
              </div>
            : todayAppts.map(a=>(
                <AdminApptCard key={a.id} a={a} services={services}
                  onDelete={()=>setAllAppts(p=>p.filter(x=>x.id!==a.id))}
                  onEdit={()=>setEditAppt({...a})}
                  onCall={()=>window.open("tel:"+a.telefono)}/>
              ))
          }
        </div>
      </div>
    );

    /* ── CALENDARIO ── */
    if(tab==="calendar") return (
      <div style={padded}>
        <AdminCalendar allAppts={allAppts} apptsByDate={apptsByDate} services={services}
          setAllAppts={setAllAppts} setEditAppt={setEditAppt} isNarrow={isNarrow}/>
      </div>
    );

    /* ── CLIENTI ── */
    if(tab==="clients") return (
      <div style={padded}>
        {clientView
          ? <ClientDetail client={clientView} allAppts={allAppts} services={services}
              onBack={()=>setClientView(null)}
              onDeleteAppt={(id)=>setAllAppts(p=>p.filter(a=>a.id!==id))}
              onEditAppt={(a)=>{setEditAppt({...a});setClientView(null);}}/>
          : <>
              <div style={{ position:"relative", marginBottom:12 }}>
                <input value={searchQ} onChange={e=>setSearchQ(e.target.value)}
                  placeholder="🔍 Cerca per nome o telefono..."
                  style={{ width:"100%", padding:"12px 16px", background:"#111",
                    border:"1px solid #1e1e1e", borderRadius:12, ...sf, fontSize:14,
                    color:"#fff", outline:"none", boxSizing:"border-box", maxWidth:520 }}/>
                {searchQ && (
                  <button onClick={()=>setSearchQ("")}
                    style={{ position:"absolute", right:isNarrow?10:524-10, top:"50%",
                      transform:"translateY(-50%)", background:"none",
                      border:"none", color:"#555", cursor:"pointer", fontSize:16 }}>✕</button>
                )}
              </div>
              <div style={{ ...sf, fontSize:12, color:"#555", marginBottom:14 }}>
                {filteredClients.length===clientMap.length
                  ? `${clientMap.length} clienti in archivio`
                  : `${filteredClients.length} risultati su ${clientMap.length}`}
              </div>
              <div style={{ display:"grid",
                gridTemplateColumns:isNarrow?"1fr":"repeat(auto-fill,minmax(340px,1fr))",
                gap:isNarrow?8:12 }}>
                {visibleClients.map(c=>{
                  const sorted=[...c.appts].sort((a,b)=>b.data.localeCompare(a.data));
                  const last=sorted[0];
                  const future=c.appts.filter(a=>a.data>=today).length;
                  return (
                    <div key={c.telefono} onClick={()=>setClientView(c)}
                      className="db-card-hover"
                      style={{ background:"#111", border:"1px solid #1e1e1e", borderRadius:14,
                        padding:"16px", cursor:"pointer",
                        display:"flex", justifyContent:"space-between", alignItems:"center" }}>
                      <div style={{ display:"flex", alignItems:"center", gap:14 }}>
                        <div style={{ width:42, height:42, borderRadius:"50%", background:"#1a1a1a",
                          border:"1px solid #2a2a2a", display:"flex", alignItems:"center",
                          justifyContent:"center", ...sfb, fontSize:16, color:"#FFD700", flexShrink:0 }}>
                          {c.nome[0]}{c.cognome[0]}
                        </div>
                        <div>
                          <div style={{ ...sf, fontSize:14, color:"#fff", fontWeight:700 }}>
                            {c.nome} {c.cognome}
                          </div>
                          <div style={{ ...sf, fontSize:11, color:"#555", marginTop:2 }}>📞 {c.telefono}</div>
                          {last&&<div style={{ ...sf, fontSize:11, color:"#333", marginTop:1 }}>
                            Ultima visita: {fmtShort(last.data)}
                          </div>}
                        </div>
                      </div>
                      <div style={{ textAlign:"right", flexShrink:0 }}>
                        <div style={{ ...sfb, fontSize:22, color:"#FFD700" }}>{c.appts.length}</div>
                        <div style={{ ...sf, fontSize:10, color:"#555" }}>visite</div>
                        {future>0&&<div style={{ ...sf, fontSize:10, color:"#4CAF50", marginTop:2 }}>
                          +{future} futuri
                        </div>}
                      </div>
                    </div>
                  );
                })}
              </div>
              {hasMoreClients && (
                <button onClick={()=>setClientPage(p=>p+1)}
                  style={{ marginTop:14, width:"100%", maxWidth:360, padding:"13px",
                    background:"#111", border:"1px solid #2a2a2a", borderRadius:12,
                    ...sf, fontSize:13, color:"#FFD700", cursor:"pointer", display:"block" }}>
                  Mostra altri ({filteredClients.length-visibleClients.length} rimasti)
                </button>
              )}
            </>
        }
      </div>
    );

    /* ── ORARI / BLOCCO SLOT ── */
    if(tab==="slots") return (
      <div style={padded}>
        <div style={{ ...sf, fontSize:13, color:"#666", marginBottom:16, padding:"12px 16px",
          background:"#111", borderRadius:12, border:"1px solid #1a1a1a", lineHeight:1.7,
          maxWidth:620 }}>
          Seleziona un giorno e tocca gli slot per bloccarli/sbloccarli.{" "}
          <span style={{ color:"#e74c3c" }}>Rosso = bloccato</span> ·{" "}
          <span style={{ color:"#555" }}>Grigio = già prenotato</span> ·{" "}
          <span style={{ color:"#333" }}>Scuro = scaduto</span>
        </div>
        {/* Day selector */}
        <div style={{ display:"flex", gap:8, overflowX:"auto", paddingBottom:10, marginBottom:20,
          scrollbarWidth:"none" }}>
          {Array.from({length:14},(_,i)=>{ const d=new Date(); d.setDate(d.getDate()+i); return d; })
            .map(d=>{
              const ds=localStr(d), sel=blockDay===ds, isSun=d.getDay()===0;
              if(isSun) return null;
              return (
                <div key={ds} onClick={()=>setBlockDay(ds)}
                  style={{ flexShrink:0, padding:"10px 14px", borderRadius:12, cursor:"pointer",
                    minWidth:52, background:sel?"#FFD700":"#111",
                    border:sel?"none":"1px solid #1e1e1e", color:sel?"#000":"#666",
                    ...sf, fontSize:11, textAlign:"center" }}>
                  <div style={{ fontWeight:700, fontSize:10 }}>{DOW_ABBR[d.getDay()]}</div>
                  <div style={{ fontSize:16, fontWeight:700, marginTop:2 }}>{d.getDate()}</div>
                  <div style={{ fontSize:9, marginTop:1 }}>{MONTH_NAMES[d.getMonth()].slice(0,3)}</div>
                </div>
              );
            })
          }
        </div>

        <div style={{ ...sf, fontSize:12, color:"#FFD700", letterSpacing:"0.2em", marginBottom:14 }}>
          {fmtMedium(blockDay).toUpperCase()}{blockDay===today&&" · OGGI"}
        </div>

        <div style={{ display:"grid", gridTemplateColumns:isNarrow?"repeat(4,1fr)":"repeat(6,1fr)", gap:8, maxWidth:640 }}>
          {getDaySlots(blockDay).map(t=>{
            const isToday=blockDay===today;
            const isPast=isToday&&toMins(t)<=nowMins();
            const booked=allAppts.some(a=>a.data===blockDay&&a.orario===t);
            const isBlock=blocked.some(b=>b.data===blockDay&&b.orario===t);
            const bAppt=booked?allAppts.find(a=>a.data===blockDay&&a.orario===t):null;
            const disabled=isPast&&!booked;
            const handleClick=()=>{
              if(disabled||booked) return;
              setBlocked(p=>isBlock?p.filter(b=>!(b.data===blockDay&&b.orario===t)):[...p,{data:blockDay,orario:t}]);
            };
            return (
              <div key={t} onClick={handleClick}
                title={booked?`${bAppt?.nome} — ${bAppt?.servizio}`:disabled?"Slot scaduto":""}
                className="db-slot-btn"
                style={{ padding:"11px 4px", textAlign:"center", borderRadius:10, ...sf, fontSize:12,
                  cursor:disabled?"not-allowed":booked?"help":"pointer",
                  background:disabled?"#080808":booked?"#0d0d0d":isBlock?"#3a0000":"#1a1a1a",
                  border:isBlock?"1px solid #c0392b":booked?"1px solid #111":disabled?"1px solid #0f0f0f":"1px solid #222",
                  color:disabled?"#222":booked?"#333":isBlock?"#e74c3c":"#aaa",
                  opacity:disabled?0.5:1 }}>
                <div style={{ fontWeight:700 }}>{t}</div>
                <div style={{ fontSize:9, marginTop:3 }}>
                  {disabled?"scaduto":booked?"PREN.":isBlock?"BLOCC.":"libero"}
                </div>
              </div>
            );
          })}
        </div>

        {/* Stats */}
        {(()=>{
          const allSlots=getDaySlots(blockDay);
          const isToday2=blockDay===today, nm=nowMins();
          const bookedN=allAppts.filter(a=>a.data===blockDay).length;
          const blockedN=blocked.filter(b=>b.data===blockDay).length;
          const pastFreeN=isToday2?allSlots.filter(t=>toMins(t)<=nm&&!allAppts.some(a=>a.data===blockDay&&a.orario===t)).length:0;
          const liberiN=Math.max(0,allSlots.length-bookedN-blockedN-pastFreeN);
          return (
            <div style={{ marginTop:20, maxWidth:360, padding:"14px 20px", background:"#111",
              borderRadius:12, border:"1px solid #1a1a1a", display:"flex", gap:24 }}>
              {[["PREN.",bookedN,"#FFD700"],["BLOCC.",blockedN,"#e74c3c"],["LIBERI",liberiN,"#4CAF50"],
                ...(isToday2&&pastFreeN>0?[["SCAD.",pastFreeN,"#333"]]:[])].map(([l,n,c])=>(
                <div key={l} style={{ textAlign:"center" }}>
                  <div style={{ ...sfb, fontSize:22, color:c }}>{n}</div>
                  <div style={{ ...sf, fontSize:10, color:"#555" }}>{l}</div>
                </div>
              ))}
            </div>
          );
        })()}
      </div>
    );

    /* ── SERVIZI + RICHIESTE ── */
    if(tab==="services") return (
      <div style={padded}>
        <div style={{ display:isNarrow?"block":"grid", gridTemplateColumns:"1fr 1fr", gap:32, alignItems:"start" }}>
          {/* Servizi */}
          <div>
            <SLabel>GESTIONE SERVIZI</SLabel>
            {services.map(s=>(
              <div key={s.id} style={{ background:"#111", border:"1px solid #1e1e1e", borderRadius:14,
                padding:"18px 20px", marginBottom:12, overflow:"hidden", position:"relative" }}>
                <div style={{ position:"absolute", top:0, left:0, bottom:0, width:4, background:svcColor }}/>
                <div style={{ paddingLeft:12 }}>
                  <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:12 }}>
                    <div style={{ ...sf, fontSize:15, color:"#fff", fontWeight:700 }}>{s.name}</div>
                    <button onClick={()=>setEditSvc({...s})}
                      style={{ background:"#1a1500", border:"1px solid #3a2a00", borderRadius:8,
                        color:"#FFD700", ...sf, fontSize:11, padding:"6px 14px", cursor:"pointer" }}>
                      ✎ Modifica
                    </button>
                  </div>
                  <div style={{ display:"flex", gap:10 }}>
                    <span style={{ ...sf, fontSize:11, padding:"4px 12px", background:"#1a1a1a",
                      borderRadius:20, color:"#aaa" }}>⏱ {s.duration} min</span>
                    <span style={{ ...sfb, fontSize:11, padding:"4px 12px", background:"#1a1500",
                      borderRadius:20, color:"#FFD700" }}>{s.price}</span>
                    <span style={{ ...sf, fontSize:11, padding:"4px 12px", background:"#1a1a1a",
                      borderRadius:20, color:"#555" }}>
                      {allAppts.filter(a=>a.servizio===s.name).length} pren.
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Richieste accesso */}
          <div style={{ marginTop:isNarrow?32:0 }}>
            <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:4 }}>
              <SLabel>RICHIESTE DI ACCESSO</SLabel>
              {pendingCount>0 && (
                <div style={{ background:"#e74c3c", borderRadius:10, padding:"2px 10px",
                  ...sf, fontSize:10, color:"#fff", marginBottom:10, fontWeight:700 }}>
                  {pendingCount} in attesa
                </div>
              )}
            </div>
            {pendingCount===0
              ? <div style={{ background:"#111", border:"1px solid #1a1a1a", borderRadius:14,
                  padding:"28px", textAlign:"center", ...sf, fontSize:13, color:"#333" }}>
                  Nessuna richiesta in attesa
                </div>
              : pendingUsers.map(u=>(
                  <div key={u.id} style={{ background:"#111", border:"1px solid #2a1a00",
                    borderRadius:14, padding:"18px 20px", marginBottom:12 }}>
                    <div style={{ display:"flex", alignItems:"center", gap:12, marginBottom:16 }}>
                      <div style={{ width:44, height:44, borderRadius:"50%", background:"#1a1a1a",
                        border:"1px solid #333", display:"flex", alignItems:"center",
                        justifyContent:"center", ...sfb, fontSize:16, color:"#FFD700", flexShrink:0 }}>
                        {u.nome[0]}{u.cognome[0]}
                      </div>
                      <div style={{ flex:1 }}>
                        <div style={{ ...sf, fontSize:15, color:"#fff", fontWeight:700 }}>
                          {u.nome} {u.cognome}
                        </div>
                        <div style={{ ...sf, fontSize:11, color:"#555", marginTop:3 }}>✉ {u.email}</div>
                        <div style={{ ...sf, fontSize:11, color:"#555" }}>📞 {u.telefono}</div>
                      </div>
                    </div>
                    <div style={{ display:"flex", gap:10 }}>
                      <button onClick={()=>onApprove(u.id)}
                        style={{ flex:1, padding:"11px", background:"#0a2000",
                          border:"1px solid #4CAF50", borderRadius:10,
                          ...sfb, fontSize:12, color:"#4CAF50", cursor:"pointer" }}>
                        ✓ APPROVA
                      </button>
                      <button onClick={()=>onReject(u.id)}
                        style={{ flex:1, padding:"11px", background:"#200000",
                          border:"1px solid #e74c3c", borderRadius:10,
                          ...sfb, fontSize:12, color:"#e74c3c", cursor:"pointer" }}>
                        ✕ RIFIUTA
                      </button>
                    </div>
                  </div>
                ))
            }
          </div>
        </div>
      </div>
    );

    /* ── NOTIFICHE ── */
    if(tab==="notif") return (
      <div style={padded}>
        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:20 }}>
          <SLabel>NOTIFICHE</SLabel>
          <div style={{ display:"flex", gap:12 }}>
            {notifs.some(n=>!n.read)&&(
              <button onClick={()=>setNotifs(p=>p.map(n=>({...n,read:true})))}
                style={{ ...sf, fontSize:12, color:"#555", background:"none", border:"none", cursor:"pointer" }}>
                Segna lette
              </button>
            )}
            {notifs.length>0&&(
              <button onClick={()=>setNotifs([])}
                style={{ ...sf, fontSize:12, color:"#e74c3c", background:"none", border:"none", cursor:"pointer" }}>
                Elimina tutte
              </button>
            )}
          </div>
        </div>
        {hiddenNotifCount>0&&(
          <div style={{ ...sf, fontSize:11, color:"#555", textAlign:"center", padding:"8px",
            background:"#0a0a0a", borderRadius:10, marginBottom:10 }}>
            Mostrando le ultime 50 · {hiddenNotifCount} precedenti nascoste
          </div>
        )}
        {notifs.length===0
          ? <div style={{ background:"#111", borderRadius:14, padding:"28px",
              textAlign:"center", ...sf, fontSize:13, color:"#333" }}>
              Nessuna notifica
            </div>
          : visibleNotifs.map(n=>(
              <div key={n.id}
                style={{ background:n.read?"#0a0a0a":"#111",
                  border:n.read?"1px solid #111":n.type==="cancel"?"1px solid #3a0000":"1px solid #2a2000",
                  borderRadius:14, padding:"14px 16px", marginBottom:10,
                  display:"flex", gap:12, alignItems:"flex-start" }}>
                <div onClick={()=>setNotifs(p=>p.map(x=>x.id===n.id?{...x,read:true}:x))}
                  style={{ width:10, height:10, borderRadius:"50%", marginTop:4, flexShrink:0, cursor:"pointer",
                    background:n.read?"transparent":n.type==="cancel"?"#e74c3c":"#FFD700",
                    border:n.read?"1px solid #1e1e1e":"none" }}/>
                <div style={{ flex:1 }} onClick={()=>setNotifs(p=>p.map(x=>x.id===n.id?{...x,read:true}:x))}>
                  <div style={{ ...sf, fontSize:13, color:n.read?"#444":"#fff", lineHeight:1.6 }}>{n.text}</div>
                  <div style={{ ...sf, fontSize:11, color:"#333", marginTop:4 }}>{n.time}</div>
                </div>
                <button onClick={()=>setNotifs(p=>p.filter(x=>x.id!==n.id))}
                  style={{ background:"none", border:"none", color:"#333", cursor:"pointer",
                    fontSize:16, padding:"0 4px", flexShrink:0 }}>✕</button>
              </div>
            ))
        }
      </div>
    );

    /* ── BACKUP ── */
    if(tab==="backup") return (
      <BackupPanel
        dbSnapshot={dbSnapshot}
        onRestoreDb={onRestoreDb}
        onChangeAdminPw={async(oldPw,newPw)=>{
          const oldHash=await sha256(oldPw);
          const stored=localStorage.getItem("dino:adminHash");
          if(oldHash!==stored) return "Password attuale errata";
          localStorage.setItem("dino:adminHash",await sha256(newPw));
          return null;
        }}
        padded={padded}
      />
    );

    return null;
  };

  // ── RENDER ADMIN ──────────────────────────────────────────────────────────
  return (
    <WebLayout syncStatus={syncStatus}>
      <AdminHeader/>
      {isNarrow && <MobileTabBar/>}

      <div style={{ display:"flex", maxWidth:isNarrow?undefined:1200,
        margin:"0 auto", minHeight:"calc(100vh - 60px)" }}>
        {!isNarrow && <Sidebar/>}
        <main style={{ flex:1, minWidth:0 }}>
          <Content/>
        </main>
      </div>

      {/* MODALS */}
      {editAppt&&<EditApptModal appt={editAppt} services={services} allAppts={allAppts}
        blocked={blocked} tick={tick}
        onSave={u=>{setAllAppts(p=>p.map(a=>a.id===u.id?u:a));setEditAppt(null);}}
        onClose={()=>setEditAppt(null)}/>}
      {editSvc&&<EditSvcModal svc={editSvc}
        onSave={u=>{setServices(p=>p.map(s=>s.id===u.id?u:s));setEditSvc(null);}}
        onClose={()=>setEditSvc(null)}/>}
      {addAppt&&<AddApptModal services={services} allAppts={allAppts} blocked={blocked} tick={tick}
        onSave={a=>{
          setAllAppts(p=>[...p,{...a,id:Date.now(),status:"confirmed"}]);
          setAddAppt(false);
          setNotifs(p=>[{id:Date.now(),read:false,time:"Adesso",type:"new",
            text:`${a.nome} ${a.cognome} → ${a.servizio} — ${fmtShort(a.data)} ${a.orario}`},...p]);
        }}
        onClose={()=>setAddAppt(false)}/>}

      {/* POPUP CONFERMA / CANCELLAZIONE */}
      {adminPopup&&(
        <div style={{ position:"fixed", inset:0, zIndex:500, display:"flex", alignItems:"center",
          justifyContent:"center", padding:24, background:"rgba(0,0,0,0.85)",
          backdropFilter:"blur(6px)", animation:"fadeIn 0.2s ease" }}>
          <div style={{ background:"#111", border:`1px solid ${adminPopup.cancelled?"#e74c3c":"#FFD700"}`,
            borderRadius:20, width:"100%", maxWidth:460,
            boxShadow:`0 32px 80px ${adminPopup.cancelled?"rgba(231,76,60,0.15)":"rgba(255,215,0,0.15)"}`,
            animation:"slideUp 0.25s ease" }}>
            <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between",
              padding:"20px 24px 16px" }}>
              <div style={{ display:"flex", alignItems:"center", gap:14 }}>
                <div style={{ width:44, height:44, borderRadius:"50%", flexShrink:0,
                  background:adminPopup.cancelled?"linear-gradient(135deg,#200000,#3a0000)":"linear-gradient(135deg,#1a1500,#3a2a00)",
                  border:`1.5px solid ${adminPopup.cancelled?"#e74c3c":"#FFD700"}`,
                  display:"flex", alignItems:"center", justifyContent:"center", fontSize:20 }}>
                  {adminPopup.cancelled?"❌":"✂"}
                </div>
                <div>
                  <div style={{ ...sfb, fontSize:13, color:adminPopup.cancelled?"#e74c3c":"#FFD700",
                    letterSpacing:"0.08em" }}>
                    {adminPopup.cancelled?"APPUNTAMENTO ANNULLATO":"NUOVA PRENOTAZIONE"}
                  </div>
                  <div style={{ ...sf, fontSize:11, color:"#555", marginTop:2 }}>Adesso</div>
                </div>
              </div>
              <button onClick={()=>setAdminPopup(null)}
                style={{ background:"#1a1a1a", border:"none", borderRadius:"50%",
                  width:32, height:32, display:"flex", alignItems:"center",
                  justifyContent:"center", color:"#888", fontSize:16, cursor:"pointer" }}>✕</button>
            </div>
            <div style={{ padding:"0 24px 24px", display:"flex", flexDirection:"column", gap:12 }}>
              <div style={{ background:"#0a0a0a", border:"1px solid #1e1e1e", borderRadius:14, padding:"18px 20px" }}>
                <div style={{ ...sfb, fontSize:18, color:"#fff", marginBottom:4 }}>
                  {adminPopup.nome} {adminPopup.cognome}
                </div>
                <div style={{ ...sf, fontSize:13, color:"#666", marginBottom:16 }}>{adminPopup.servizio}</div>
                <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr 1fr", gap:10 }}>
                  {[{icon:"📅",label:"Data",val:fmtShort(adminPopup.data)},
                    {icon:"🕐",label:"Inizio",val:adminPopup.orario},
                    {icon:"🕑",label:"Fine",val:adminPopup.fine},
                  ].map(item=>(
                    <div key={item.label} style={{ background:"#111", border:"1px solid #1e1e1e",
                      borderRadius:12, padding:"12px 8px", textAlign:"center" }}>
                      <div style={{ fontSize:18, marginBottom:5 }}>{item.icon}</div>
                      <div style={{ ...sf, fontSize:9, color:"#555", letterSpacing:"0.1em",
                        textTransform:"uppercase", marginBottom:3 }}>{item.label}</div>
                      <div style={{ ...sfb, fontSize:12, color:adminPopup.cancelled?"#e74c3c":"#FFD700" }}>
                        {item.val}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              <button onClick={()=>setAdminPopup(null)}
                style={{ width:"100%", padding:"14px",
                  background:adminPopup.cancelled?"#e74c3c":"#FFD700",
                  color:"#000", border:"none", borderRadius:12,
                  ...sfb, fontSize:13, letterSpacing:"0.08em", cursor:"pointer" }}>
                OK, HO VISTO ✓
              </button>
            </div>
          </div>
        </div>
      )}
    </WebLayout>
  );
}


// ─── ADMIN CALENDAR (aggiornato per web) ──────────────────────────────────────
function AdminCalendar({ allAppts, apptsByDate, services, setAllAppts, setEditAppt, isNarrow }) {
  const [offset, setOffset] = useState(0);
  const [selDay, setSelDay] = useState(todayStr());

  const weekStart = useMemo(()=>{
    const d=new Date(); d.setHours(0,0,0,0);
    d.setDate(d.getDate()-d.getDay()+1+offset*7);
    return d;
  },[offset]);

  const days = Array.from({length:6},(_,i)=>{ const d=new Date(weekStart); d.setDate(d.getDate()+i); return d; });

  const selAppts = useMemo(()=>
    (apptsByDate.get(selDay)||[]).slice().sort((a,b)=>a.orario.localeCompare(b.orario))
  ,[apptsByDate,selDay]);

  return (
    <div>
      {/* Week nav */}
      <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:16 }}>
        <button onClick={()=>setOffset(o=>o-1)}
          style={{ background:"#111", border:"1px solid #222", borderRadius:10,
            color:"#FFD700", ...sf, fontSize:14, padding:"8px 18px", cursor:"pointer" }}>‹</button>
        <div style={{ ...sf, fontSize:13, color:"#aaa" }}>
          {weekStart.toLocaleDateString("it-IT",{day:"numeric",month:"short"})} –{" "}
          {days[5].toLocaleDateString("it-IT",{day:"numeric",month:"short",year:"numeric"})}
        </div>
        <button onClick={()=>setOffset(o=>o+1)}
          style={{ background:"#111", border:"1px solid #222", borderRadius:10,
            color:"#FFD700", ...sf, fontSize:14, padding:"8px 18px", cursor:"pointer" }}>›</button>
      </div>
      {offset!==0&&(
        <button onClick={()=>setOffset(0)}
          style={{ width:"100%", background:"none", border:"none", color:"#555",
            ...sf, fontSize:11, cursor:"pointer", marginBottom:10 }}>
          ↩ Torna a questa settimana
        </button>
      )}

      {/* Week grid */}
      <div style={{ display:"grid", gridTemplateColumns:"repeat(6,1fr)", gap:8, marginBottom:20 }}>
        {days.map(d=>{
          const ds=localStr(d);
          const cnt=(apptsByDate.get(ds)||[]).length;
          const isT=ds===todayStr(), isSel=ds===selDay;
          return (
            <div key={ds} onClick={()=>setSelDay(ds)} className="db-card-hover"
              style={{ background:isSel?"#FFD700":isT?"#1a1500":"#111",
                border:isT&&!isSel?"1px solid #3a2a00":"1px solid #1e1e1e",
                borderRadius:12, padding:isNarrow?"10px 4px":"14px 8px",
                textAlign:"center", cursor:"pointer" }}>
              <div style={{ ...sf, fontSize:11, color:isSel?"#000":isT?"#FFD700":"#555" }}>
                {DOW_ABBR[d.getDay()]}
              </div>
              <div style={{ ...sfb, fontSize:isNarrow?18:22, color:isSel?"#000":isT?"#FFD700":"#fff", marginTop:3 }}>
                {d.getDate()}
              </div>
              {cnt>0&&(
                <div style={{ ...sf, fontSize:10, color:isSel?"#333":"#FFD700",
                  marginTop:4, fontWeight:700 }}>{cnt} appt</div>
              )}
            </div>
          );
        })}
      </div>

      <div style={{ ...sf, fontSize:11, color:"#FFD700", letterSpacing:"0.2em", marginBottom:12 }}>
        {fmtLong(selDay).toUpperCase()}
      </div>

      {/* Appuntamenti del giorno selezionato */}
      <div style={{ display:isNarrow?"block":"grid",
        gridTemplateColumns:isNarrow?"1fr":selAppts.length>3?"1fr 1fr":"1fr",
        gap:isNarrow?0:12 }}>
        {selAppts.length===0
          ? <div style={{ background:"#111", border:"1px solid #1a1a1a", borderRadius:12,
              padding:"28px", textAlign:"center", ...sf, fontSize:13, color:"#333" }}>
              Nessun appuntamento
            </div>
          : selAppts.map(a=>(
              <AdminApptCard key={a.id} a={a} services={services}
                onDelete={()=>setAllAppts(p=>p.filter(x=>x.id!==a.id))}
                onEdit={()=>setEditAppt({...a})}
                onCall={()=>window.open("tel:"+a.telefono)}/>
            ))
        }
      </div>
    </div>
  );
}

// ─── CLIENT DETAIL (stile invariato, solo font adattati) ─────────────────────
function ClientDetail({ client, allAppts, services, onBack, onDeleteAppt, onEditAppt }) {
  const cAppts = allAppts.filter(a=>a.telefono===client.telefono).sort((a,b)=>b.data.localeCompare(a.data));
  const totalSpend = cAppts.reduce((s,a)=>{ const svc=services.find(x=>x.name===a.servizio);
    const p=parseFloat((svc?.price||"€0,00").replace("€","").replace(",",".").trim()); return s+p; },0);
  const favSvc = Object.entries(cAppts.reduce((m,a)=>({...m,[a.servizio]:(m[a.servizio]||0)+1}),{}))
    .sort((a,b)=>b[1]-a[1])[0];
  return (
    <div>
      <button onClick={onBack}
        style={{ background:"none", border:"none", color:"#FFD700", ...sf,
          fontSize:14, cursor:"pointer", padding:"0 0 14px", display:"flex", alignItems:"center", gap:6 }}>
        ‹ Clienti
      </button>
      <div style={{ display:"grid", gridTemplateColumns:"1fr 340px", gap:24, alignItems:"start",
        "@media(max-width:767px)":{ gridTemplateColumns:"1fr" } }}>
        {/* Profile */}
        <div>
          <div style={{ background:"#111", border:"1px solid #1e1e1e", borderRadius:16,
            padding:"24px", marginBottom:16 }}>
            <div style={{ display:"flex", alignItems:"center", gap:16, marginBottom:20 }}>
              <div style={{ width:56, height:56, borderRadius:"50%", background:"#1a1a1a",
                border:"2px solid #FFD700", display:"flex", alignItems:"center",
                justifyContent:"center", ...sfb, fontSize:22, color:"#FFD700" }}>
                {client.nome[0]}{client.cognome[0]}
              </div>
              <div>
                <div style={{ ...sf, fontSize:18, color:"#fff", fontWeight:700 }}>
                  {client.nome} {client.cognome}
                </div>
                <div style={{ ...sf, fontSize:12, color:"#555", marginTop:4 }}>📞 {client.telefono}</div>
                {client.email&&<div style={{ ...sf, fontSize:12, color:"#555" }}>✉ {client.email}</div>}
              </div>
            </div>
            <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr 1fr", gap:10 }}>
              {[[cAppts.length,"visite"],["€"+totalSpend.toFixed(0),"spesa tot."],
                [favSvc?favSvc[0].split(" ")[0]:"—","serv. fav."]].map(([v,l])=>(
                <div key={l} style={{ background:"#0a0a0a", borderRadius:10, padding:"12px", textAlign:"center" }}>
                  <div style={{ ...sfb, fontSize:20, color:"#FFD700" }}>{v}</div>
                  <div style={{ ...sf, fontSize:10, color:"#444" }}>{l}</div>
                </div>
              ))}
            </div>
            <div style={{ display:"flex", gap:10, marginTop:16 }}>
              <a href={`tel:${client.telefono}`}
                style={{ flex:1, padding:"11px", background:"#1a1500", border:"1px solid #3a2a00",
                  borderRadius:10, ...sf, fontSize:13, color:"#FFD700", textAlign:"center" }}>
                📞 Chiama
              </a>
              {client.email&&(
                <a href={`mailto:${client.email}`}
                  style={{ flex:1, padding:"11px", background:"#0a1a0a", border:"1px solid #0a3a0a",
                    borderRadius:10, ...sf, fontSize:13, color:"#4CAF50", textAlign:"center" }}>
                  ✉ Email
                </a>
              )}
            </div>
          </div>
          {/* Storico */}
          <div style={{ ...sf, fontSize:11, color:"#FFD700", letterSpacing:"0.2em", marginBottom:12 }}>
            STORICO APPUNTAMENTI
          </div>
          {cAppts.map(a=>{
            const isPast=a.data<todayStr();
            return (
              <div key={a.id} style={{ background:"#111", border:"1px solid #1e1e1e", borderRadius:12,
                padding:"12px 16px", marginBottom:10, opacity:isPast?0.7:1,
                overflow:"hidden", position:"relative" }}>
                <div style={{ position:"absolute", left:0, top:0, bottom:0, width:3, background:svcColor }}/>
                <div style={{ paddingLeft:10, display:"flex", justifyContent:"space-between", alignItems:"center" }}>
                  <div>
                    <div style={{ ...sf, fontSize:14, color:"#fff", fontWeight:700 }}>{a.servizio}</div>
                    <div style={{ ...sf, fontSize:11, color:"#555" }}>{fmtMedium(a.data)} · {a.orario}</div>
                  </div>
                  <div style={{ display:"flex", gap:8 }}>
                    {!isPast&&(
                      <button onClick={()=>onEditAppt(a)}
                        style={{ background:"transparent", border:"1px solid #2a2000", borderRadius:8,
                          color:"#FFD700", ...sf, fontSize:11, padding:"4px 10px", cursor:"pointer" }}>✎</button>
                    )}
                    <button onClick={()=>onDeleteAppt(a.id)}
                      style={{ background:"transparent", border:"1px solid #2a0000", borderRadius:8,
                        color:"#e74c3c", ...sf, fontSize:11, padding:"4px 10px", cursor:"pointer" }}>🗑</button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ─── ADMIN APPT CARD ──────────────────────────────────────────────────────────
function AdminApptCard({ a, services, onDelete, onEdit, onCall }) {
  const [confirm,setConfirm]=useState(false);
  const isPast = a.data<todayStr()||(a.data===todayStr()&&toMins(a.orario)+a.duration<nowMins());
  return (
    <div className="db-card-hover" style={{ background:"#111", border:"1px solid #1e1e1e", borderRadius:14,
      padding:"14px 16px", marginBottom:10, opacity:isPast?0.65:1,
      overflow:"hidden", position:"relative" }}>
      <div style={{ position:"absolute", left:0, top:0, bottom:0, width:4, background:svcColor }}/>
      <div style={{ paddingLeft:10 }}>
        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start", marginBottom:10 }}>
          <div>
            <div style={{ ...sf, fontSize:14, color:"#fff", fontWeight:700 }}>{a.nome} {a.cognome}</div>
            <div style={{ ...sf, fontSize:11, color:"#555", marginTop:2 }}>📞 {a.telefono}</div>
          </div>
          <div style={{ textAlign:"right" }}>
            <div style={{ ...sfb, fontSize:17, color:"#FFD700" }}>{a.orario}</div>
            <div style={{ ...sf, fontSize:10, color:"#555" }}>→ {addMins(a.orario,a.duration||35)}</div>
          </div>
        </div>
        <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:12 }}>
          <span style={{ ...sf, fontSize:11, padding:"3px 10px", background:"#0a0a0a",
            borderRadius:20, color:svcColor, border:`1px solid ${svcColor}33` }}>
            ✂ {a.servizio}
          </span>
          <span style={{ ...sf, fontSize:10, color:"#444" }}>{a.duration} min</span>
          {isPast&&<span style={{ ...sf, fontSize:10, color:"#333", marginLeft:"auto" }}>✓ Completato</span>}
        </div>
        <div style={{ display:"flex", gap:8 }}>
          <button onClick={onCall}
            style={{ flex:1, padding:"8px", background:"#0a1500", border:"1px solid #1a3000",
              borderRadius:8, ...sf, fontSize:11, color:"#4CAF50", cursor:"pointer" }}>
            📞 Chiama
          </button>
          <button onClick={onEdit}
            style={{ flex:1, padding:"8px", background:"transparent", border:"1px solid #2a2000",
              borderRadius:8, ...sf, fontSize:11, color:"#FFD700", cursor:"pointer" }}>
            ✎ Modifica
          </button>
          {!confirm
            ? <button onClick={()=>setConfirm(true)}
                style={{ flex:1, padding:"8px", background:"transparent", border:"1px solid #2a0000",
                  borderRadius:8, ...sf, fontSize:11, color:"#e74c3c", cursor:"pointer" }}>
                🗑 Cancella
              </button>
            : <button onClick={onDelete}
                style={{ flex:1, padding:"8px", background:"#e74c3c", border:"none",
                  borderRadius:8, ...sf, fontSize:11, color:"#fff", cursor:"pointer", fontWeight:700 }}>
                Conferma?
              </button>
          }
        </div>
      </div>
    </div>
  );
}

// ─── MODAL (web: overlay centrato con card max-width) ─────────────────────────
function Modal({ children, title, onClose }) {
  return (
    <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.9)", zIndex:400,
      display:"flex", alignItems:"center", justifyContent:"center",
      padding:24, animation:"fadeIn 0.2s ease", overflowY:"auto" }}>
      <div style={{ background:"#111", border:"1px solid #222", borderRadius:20,
        width:"100%", maxWidth:520, maxHeight:"90vh", overflowY:"auto",
        animation:"slideUp 0.25s ease" }}>
        {/* Modal header */}
        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between",
          padding:"20px 24px 0" }}>
          <div style={{ ...sf, fontSize:16, color:"#fff", fontWeight:700 }}>{title}</div>
          <button onClick={onClose}
            style={{ background:"#1a1a1a", border:"none", borderRadius:"50%",
              width:32, height:32, display:"flex", alignItems:"center",
              justifyContent:"center", color:"#888", fontSize:16, cursor:"pointer" }}>✕</button>
        </div>
        {/* Modal content */}
        <div style={{ padding:"20px 24px 28px" }}>
          {children}
        </div>
      </div>
    </div>
  );
}

// ─── ADD APPT MODAL ───────────────────────────────────────────────────────────
function AddApptModal({ services, allAppts, blocked, tick, onSave, onClose }) {
  const [form,setForm]=useState({nome:"",cognome:"",telefono:"",servizio:services[0]?.name||"",data:todayStr(),orario:""});
  const [errors,setErrors]=useState({});
  const set=(k,v)=>{ setForm(p=>({...p,[k]:v})); setErrors(p=>({...p,[k]:""})); };
  const svc=services.find(s=>s.name===form.servizio);

  const slots=useMemo(()=>
    form.data&&svc?getAvailableSlots(form.data,svc.duration,allAppts,blocked).filter(s=>s.status==="free"):[]
  ,[form.data,form.servizio,allAppts,blocked,tick]); // eslint-disable-line

  useEffect(()=>{ if(form.orario&&!slots.find(s=>s.time===form.orario)) setForm(p=>({...p,orario:""})); },[slots]);

  const validatePhone=(v)=>{
    const d=v.replace(/\s/g,"");
    if(!/^\d+$/.test(d)) return "Solo cifre";
    if(d.length!==10) return "Esattamente 10 cifre";
    return null;
  };
  const validate=()=>{
    const e={};
    if(!form.nome.trim()) e.nome="Obbligatorio";
    if(!form.cognome.trim()) e.cognome="Obbligatorio";
    const pe=validatePhone(form.telefono); if(pe) e.telefono=pe;
    if(!form.orario) e.orario="Seleziona un orario";
    const dow=getDayOfWeek(form.data);
    if(dow===0) e.data="Domenica chiuso";
    setErrors(e); return !Object.keys(e).length;
  };

  const phoneDigits=form.telefono.replace(/\s/g,"");
  const phoneOk=/^\d{10}$/.test(phoneDigits);

  const inputStyle = (err) => ({
    width:"100%", padding:"10px 14px",
    border:`1px solid ${err?"#e74c3c":phoneOk&&form.telefono?"#4CAF50":"#222"}`,
    borderRadius:10, ...sf, fontSize:13, color:"#fff",
    background:"#0a0a0a", outline:"none", boxSizing:"border-box"
  });

  return (
    <Modal title="➕ Nuovo appuntamento" onClose={onClose}>
      {[{k:"nome",l:"Nome",t:"text"},{k:"cognome",l:"Cognome",t:"text"}].map(f2=>(
        <div key={f2.k} style={{marginBottom:14}}>
          <div style={{...sf,fontSize:12,color:"#888",marginBottom:5}}>{f2.l}</div>
          <input type={f2.t} value={form[f2.k]} onChange={e=>set(f2.k,e.target.value)}
            style={{...inputStyle(errors[f2.k]),border:`1px solid ${errors[f2.k]?"#e74c3c":"#222"}`}}/>
          {errors[f2.k]&&<div style={{...sf,fontSize:11,color:"#e74c3c",marginTop:3}}>⚠ {errors[f2.k]}</div>}
        </div>
      ))}
      <div style={{marginBottom:14}}>
        <div style={{...sf,fontSize:12,color:"#888",marginBottom:5}}>Telefono</div>
        <input type="tel" value={form.telefono}
          onChange={e=>{ const v=e.target.value.replace(/[^0-9]/g,"").slice(0,10); set("telefono",v); }}
          placeholder="es. 3331234567" maxLength={10}
          style={{...inputStyle(errors.telefono),border:`1px solid ${errors.telefono?"#e74c3c":phoneOk?"#4CAF50":"#222"}`}}/>
        <div style={{display:"flex",justifyContent:"space-between",marginTop:3}}>
          {errors.telefono&&<div style={{...sf,fontSize:11,color:"#e74c3c"}}>⚠ {errors.telefono}</div>}
          {phoneOk&&<div style={{...sf,fontSize:11,color:"#4CAF50",marginLeft:"auto"}}>✓ Valido</div>}
          <div style={{...sf,fontSize:11,color:"#444",marginLeft:"auto"}}>{phoneDigits.length}/10</div>
        </div>
      </div>
      <div style={{marginBottom:14}}>
        <div style={{...sf,fontSize:12,color:"#888",marginBottom:5}}>Servizio</div>
        <select value={form.servizio} onChange={e=>{ set("servizio",e.target.value); set("orario",""); }}
          style={{width:"100%",padding:"10px 14px",border:"1px solid #222",borderRadius:10,...sf,fontSize:13,color:"#fff",background:"#0a0a0a",outline:"none",boxSizing:"border-box"}}>
          {services.map(s=><option key={s.id} value={s.name}>{s.name} – {s.price}</option>)}
        </select>
      </div>
      <div style={{marginBottom:14}}>
        <div style={{...sf,fontSize:12,color:"#888",marginBottom:5}}>Data</div>
        <input type="date" value={form.data} min={todayStr()}
          onChange={e=>{ set("data",e.target.value); set("orario",""); }}
          style={{...inputStyle(errors.data),border:`1px solid ${errors.data?"#e74c3c":"#222"}`}}/>
        {errors.data&&<div style={{...sf,fontSize:11,color:"#e74c3c",marginTop:3}}>⚠ {errors.data}</div>}
        {form.data&&<div style={{...sf,fontSize:11,color:"#555",marginTop:3}}>{getScheduleHint(form.data)}</div>}
      </div>
      {form.data&&getDayOfWeek(form.data)!==0&&(
        <div style={{marginBottom:16}}>
          <div style={{...sf,fontSize:12,color:"#888",marginBottom:8}}>Orario disponibile</div>
          {slots.length===0
            ? <div style={{...sf,fontSize:12,color:"#555",padding:"12px",textAlign:"center",background:"#0a0a0a",borderRadius:10}}>Nessun orario disponibile</div>
            : <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:8}}>
                {slots.map(({time:t})=>(
                  <div key={t} onClick={()=>set("orario",t)}
                    style={{padding:"9px 4px",textAlign:"center",borderRadius:10,...sf,fontSize:12,cursor:"pointer",
                      background:form.orario===t?"#FFD700":"#1a1a1a",color:form.orario===t?"#000":"#aaa",
                      fontWeight:form.orario===t?700:400,border:form.orario===t?"none":"1px solid #222"}}>
                    {t}
                  </div>
                ))}
              </div>
          }
          {errors.orario&&<div style={{...sf,fontSize:11,color:"#e74c3c",marginTop:5}}>⚠ {errors.orario}</div>}
        </div>
      )}
      <div style={{display:"flex",gap:12,marginTop:8}}>
        <button onClick={()=>{ if(validate()) onSave({...form,duration:svc?.duration||35}); }}
          style={{flex:1,padding:"13px",background:"#FFD700",color:"#000",border:"none",borderRadius:12,...sfb,fontSize:13,cursor:"pointer"}}>
          AGGIUNGI
        </button>
        <button onClick={onClose}
          style={{flex:1,padding:"13px",background:"transparent",color:"#aaa",border:"2px solid #222",borderRadius:12,...sfb,fontSize:13,cursor:"pointer"}}>
          ANNULLA
        </button>
      </div>
    </Modal>
  );
}

// ─── EDIT APPT MODAL ──────────────────────────────────────────────────────────
function EditApptModal({ appt, services, allAppts, blocked, tick, onSave, onClose }) {
  const [form,setForm]=useState({...appt});
  const [errors,setErrors]=useState({});
  const set=(k,v)=>{ setForm(p=>({...p,[k]:v})); setErrors(p=>({...p,[k]:""})); };
  const svc=services.find(s=>s.name===form.servizio);
  const otherAppts=allAppts.filter(a=>a.id!==appt.id);
  const slots=useMemo(()=>
    form.data?getAvailableSlots(form.data,svc?.duration||35,otherAppts,blocked):[]
  ,[form.data,form.servizio,allAppts,blocked,tick]); // eslint-disable-line
  useEffect(()=>{
    if(form.orario&&form.data!==appt.data){ const found=slots.find(s=>s.time===form.orario&&s.status==="free"); if(!found) setForm(p=>({...p,orario:""})); }
  },[slots]);
  const validatePhone=(v)=>{ const d=v.replace(/\s/g,""); if(!/^\d+$/.test(d)||d.length===0) return "Solo cifre"; if(d.length!==10) return "Esattamente 10 cifre"; return null; };
  const validate=()=>{
    const e={}; if(!form.nome.trim()) e.nome="Obbligatorio"; if(!form.cognome.trim()) e.cognome="Obbligatorio";
    const pe=validatePhone(form.telefono); if(pe) e.telefono=pe; if(!form.orario) e.orario="Seleziona un orario";
    const dow=getDayOfWeek(form.data); if(dow===0) e.data="Domenica chiuso";
    setErrors(e); return !Object.keys(e).length;
  };
  const freeSlots=slots.filter(s=>s.status==="free");
  return (
    <Modal title="✎ Modifica appuntamento" onClose={onClose}>
      {[{k:"nome",l:"Nome",t:"text"},{k:"cognome",l:"Cognome",t:"text"}].map(f2=>(
        <div key={f2.k} style={{marginBottom:14}}>
          <div style={{...sf,fontSize:12,color:"#888",marginBottom:5}}>{f2.l}</div>
          <input type={f2.t} value={form[f2.k]} onChange={e=>set(f2.k,e.target.value)}
            style={{width:"100%",padding:"10px 14px",border:`1px solid ${errors[f2.k]?"#e74c3c":"#222"}`,borderRadius:10,...sf,fontSize:13,color:"#fff",background:"#0a0a0a",outline:"none",boxSizing:"border-box"}}/>
          {errors[f2.k]&&<div style={{...sf,fontSize:11,color:"#e74c3c",marginTop:3}}>⚠ {errors[f2.k]}</div>}
        </div>
      ))}
      <div style={{marginBottom:14}}>
        <div style={{...sf,fontSize:12,color:"#888",marginBottom:5}}>Telefono</div>
        <input type="tel" value={form.telefono} onChange={e=>{ const v=e.target.value.replace(/[^0-9\s+]/g,""); set("telefono",v); }}
          style={{width:"100%",padding:"10px 14px",border:`1px solid ${errors.telefono?"#e74c3c":"#222"}`,borderRadius:10,...sf,fontSize:13,color:"#fff",background:"#0a0a0a",outline:"none",boxSizing:"border-box"}}/>
        {errors.telefono&&<div style={{...sf,fontSize:11,color:"#e74c3c",marginTop:3}}>⚠ {errors.telefono}</div>}
      </div>
      <div style={{marginBottom:14}}>
        <div style={{...sf,fontSize:12,color:"#888",marginBottom:5}}>Servizio</div>
        <select value={form.servizio} onChange={e=>{ const s=services.find(x=>x.name===e.target.value); set("servizio",e.target.value); setForm(p=>({...p,duration:s?.duration||35,orario:""})); }}
          style={{width:"100%",padding:"10px 14px",border:"1px solid #222",borderRadius:10,...sf,fontSize:13,color:"#fff",background:"#0a0a0a",outline:"none",boxSizing:"border-box"}}>
          {services.map(s=><option key={s.id} value={s.name}>{s.name}</option>)}
        </select>
      </div>
      <div style={{marginBottom:14}}>
        <div style={{...sf,fontSize:12,color:"#888",marginBottom:5}}>Data</div>
        <input type="date" value={form.data} min={todayStr()} onChange={e=>{ set("data",e.target.value); set("orario",""); }}
          style={{width:"100%",padding:"10px 14px",border:`1px solid ${errors.data?"#e74c3c":"#222"}`,borderRadius:10,...sf,fontSize:13,color:"#fff",background:"#0a0a0a",outline:"none",boxSizing:"border-box"}}/>
        {errors.data&&<div style={{...sf,fontSize:11,color:"#e74c3c",marginTop:3}}>⚠ {errors.data}</div>}
        {form.data&&<div style={{...sf,fontSize:11,color:"#555",marginTop:3}}>{getScheduleHint(form.data)}</div>}
      </div>
      <div style={{marginBottom:16}}>
        <div style={{...sf,fontSize:12,color:"#888",marginBottom:8}}>Orario</div>
        {slots.length===0
          ? <div style={{...sf,fontSize:12,color:"#555",padding:"12px",textAlign:"center",background:"#0a0a0a",borderRadius:10}}>Nessun orario disponibile</div>
          : <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:6}}>
              {slots.map(({time:t,status})=>{
                const isFree=status==="free", isCurrent=t===appt.orario&&form.data===appt.data, isSel=form.orario===t, canPick=isFree||isCurrent;
                return (
                  <div key={t} onClick={()=>canPick&&set("orario",t)} title={!canPick?"Non disponibile":""}
                    style={{padding:"9px 4px",textAlign:"center",borderRadius:10,...sf,fontSize:12,cursor:canPick?"pointer":"not-allowed",
                      background:isSel?"#FFD700":isCurrent&&!isSel?"#1a2a00":isFree?"#1a1a1a":"#0a0a0a",
                      color:isSel?"#000":isCurrent&&!isSel?"#4CAF50":isFree?"#aaa":"#2a2a2a",
                      border:isSel?"none":isCurrent?"1px solid #4CAF50":isFree?"1px solid #222":"1px solid #111"}}>
                    {t}
                  </div>
                );
              })}
            </div>
        }
        {errors.orario&&<div style={{...sf,fontSize:11,color:"#e74c3c",marginTop:5}}>⚠ {errors.orario}</div>}
      </div>
      <div style={{display:"flex",gap:12}}>
        <button onClick={()=>{ if(validate()) onSave({...form,duration:svc?.duration||form.duration||35}); }}
          style={{flex:1,padding:"13px",background:"#FFD700",color:"#000",border:"none",borderRadius:12,...sfb,fontSize:13,cursor:"pointer"}}>
          SALVA
        </button>
        <button onClick={onClose}
          style={{flex:1,padding:"13px",background:"transparent",color:"#aaa",border:"2px solid #222",borderRadius:12,...sfb,fontSize:13,cursor:"pointer"}}>
          ANNULLA
        </button>
      </div>
    </Modal>
  );
}

// ─── EDIT SVC MODAL ───────────────────────────────────────────────────────────
function EditSvcModal({ svc, onSave, onClose }) {
  const [form,setForm]=useState({...svc});
  return (
    <Modal title="✎ Modifica servizio" onClose={onClose}>
      {[{k:"name",l:"Nome servizio",t:"text"},{k:"price",l:"Prezzo (es. € 15,00)",t:"text"},{k:"duration",l:"Durata (minuti)",t:"number"}].map(f2=>(
        <div key={f2.k} style={{marginBottom:16}}>
          <div style={{...sf,fontSize:12,color:"#888",marginBottom:5}}>{f2.l}</div>
          <input type={f2.t} value={form[f2.k]} onChange={e=>setForm(p=>({...p,[f2.k]:f2.t==="number"?Number(e.target.value):e.target.value}))}
            style={{width:"100%",padding:"11px 14px",border:"1px solid #222",borderRadius:10,...sf,fontSize:14,color:"#fff",background:"#0a0a0a",outline:"none",boxSizing:"border-box"}}/>
        </div>
      ))}
      <div style={{display:"flex",gap:12,marginTop:8}}>
        <button onClick={()=>onSave(form)}
          style={{flex:1,padding:"13px",background:"#FFD700",color:"#000",border:"none",borderRadius:12,...sfb,fontSize:13,cursor:"pointer"}}>
          SALVA
        </button>
        <button onClick={onClose}
          style={{flex:1,padding:"13px",background:"transparent",color:"#aaa",border:"2px solid #222",borderRadius:12,...sfb,fontSize:13,cursor:"pointer"}}>
          ANNULLA
        </button>
      </div>
    </Modal>
  );
}

// ─── ATOMS (web-adapted) ─────────────────────────────────────────────────────
function Toggle({ on, toggle }) {
  return (
    <div onClick={toggle} style={{ width:48, height:26, borderRadius:13,
      background:on?"#FFD700":"#333", position:"relative", cursor:"pointer",
      flexShrink:0, transition:"background 0.2s" }}>
      <div style={{ position:"absolute", top:3, left:on?22:3, width:20, height:20,
        borderRadius:"50%", background:"#fff", boxShadow:"0 1px 4px rgba(0,0,0,0.3)",
        transition:"left 0.2s" }}/>
    </div>
  );
}

function BtnBig({ children, onClick, yellow, outline, disabled }) {
  return (
    <button onClick={disabled?undefined:onClick} disabled={disabled}
      style={{ width:"100%", padding:"14px 20px",
        border:outline?"2px solid rgba(255,255,255,0.2)":"none",
        background:disabled?"#1e1e1e":yellow?"#FFD700":"transparent",
        color:disabled?"#444":yellow?"#000":"#fff",
        borderRadius:12, fontSize:14, fontWeight:700, letterSpacing:"0.06em", ...sfb,
        cursor:disabled?"not-allowed":"pointer", opacity:disabled?0.6:1,
        transition:"opacity 0.15s, filter 0.15s" }}>
      {children}
    </button>
  );
}

// StickyBtn: usato nel wizard di prenotazione su mobile
function StickyBtn({ children, onClick }) {
  return (
    <div style={{ position:"sticky", bottom:0, padding:"12px 0 20px",
      background:"linear-gradient(transparent,#000 40%)" }}>
      <button onClick={onClick}
        style={{ width:"100%", padding:"16px", background:"#FFD700", color:"#000",
          border:"none", borderRadius:12, fontSize:14, fontWeight:700,
          letterSpacing:"0.08em", ...sfb, cursor:"pointer",
          boxShadow:"0 6px 24px rgba(255,215,0,0.3)" }}>
        {children}
      </button>
    </div>
  );
}

// Web-style input (usato in login/register)
function WebInput({ type, value, onChange, placeholder, error, padRight, onKeyDown }) {
  return (
    <input type={type} value={value} placeholder={placeholder} onKeyDown={onKeyDown}
      onChange={e=>onChange(e.target.value)}
      style={{ width:"100%",
        padding:`13px ${padRight?"48px":"18px"} 13px 18px`,
        border:`1.5px solid ${error?"#e74c3c":"#1e1e1e"}`,
        borderRadius:12, ...sf, fontSize:15, color:"#fff",
        background:"#111", outline:"none", boxSizing:"border-box",
        transition:"border-color 0.18s" }}/>
  );
}

function WebField({ label, children, error, style:extraStyle }) {
  return (
    <div style={extraStyle}>
      <div style={{ ...sf, fontSize:13, color:"#555", fontWeight:600, marginBottom:7 }}>{label}</div>
      {children}
      {error && <div style={{ ...sf, fontSize:12, color:"#e74c3c", marginTop:4 }}>⚠ {error}</div>}
    </div>
  );
}

function DarkInput({ type, value, onChange, placeholder, error, pr }) {
  return (
    <input type={type} value={value} placeholder={placeholder} onChange={e=>onChange(e.target.value)}
      style={{ width:"100%", padding:`12px ${pr?"44px":"16px"} 12px 16px`,
        border:`1.5px solid ${error?"#e74c3c":"#1e1e1e"}`,
        borderRadius:10, ...sf, fontSize:14, color:"#fff",
        background:"#0a0a0a", outline:"none", boxSizing:"border-box" }}/>
  );
}

function EyeBtn({ show, toggle }) {
  return (
    <span onClick={toggle}
      style={{ position:"absolute", right:14, top:"50%", transform:"translateY(-50%)",
        cursor:"pointer", fontSize:16, color:"#555", userSelect:"none" }}>
      {show?"🙈":"👁"}
    </span>
  );
}

function FieldLabel({ children, dark }) {
  return (
    <div style={{ ...sf, fontSize:13, color:dark?"#888":"#555", fontWeight:600, marginBottom:6 }}>
      {children}
    </div>
  );
}

function Divider({ label }) {
  return (
    <div style={{ display:"flex", alignItems:"center", gap:14, margin:"22px 0" }}>
      <div style={{ flex:1, height:1, background:"#1a1a1a" }}/>
      <span style={{ ...sf, fontSize:12, color:"#444" }}>{label}</span>
      <div style={{ flex:1, height:1, background:"#1a1a1a" }}/>
    </div>
  );
}

function SLabel({ children }) {
  return (
    <div style={{ ...sf, fontSize:10, color:"#FFD700", letterSpacing:"0.3em",
      textTransform:"uppercase", padding:"4px 0 12px" }}>
      {children}
    </div>
  );
}

function Bubble({ n, top, right }) {
  return (
    <div style={{ ...(top!==undefined?{position:"absolute",top,right}:{}),
      width:18, height:18, borderRadius:"50%", background:"#e74c3c",
      color:"#fff", ...sf, fontSize:9, display:"flex", alignItems:"center",
      justifyContent:"center", fontWeight:700, pointerEvents:"none" }}>{n}</div>
  );
}

function ErrBox({ msg }) {
  return (
    <div style={{ ...sf, fontSize:13, color:"#e74c3c", padding:"12px 16px",
      background:"#1a0000", borderRadius:10, margin:"14px 0",
      border:"1px solid #3a0000" }}>
      ⚠ {msg}
    </div>
  );
}

// Stripes decorative — usato nel pannello hero del login
function Stripes() {
  return (
    <div style={{ position:"absolute", inset:0, background:"#000", zIndex:0, overflow:"hidden" }}>
      {[15,22,29].map(t=>(
        <div key={t} style={{ position:"absolute", left:"-10%", top:t+"%", width:"120%", height:3,
          background:"#FFD700", opacity:t===15?0.9:t===22?0.6:0.3,
          transform:"rotate(-45deg)", transformOrigin:"left center" }}/>
      ))}
      {[60,67,74].map(t=>(
        <div key={t} style={{ position:"absolute", left:"50%", top:t+"%", width:"120%", height:3,
          background:"#FFD700", opacity:t===60?0.9:t===67?0.6:0.3,
          transform:"rotate(-45deg)", transformOrigin:"left center" }}/>
      ))}
      <div style={{ position:"absolute", bottom:0, left:0, right:0, height:"45%", background:"#FFD700" }}/>
      <div style={{ position:"absolute", bottom:"43%", left:"-5%", right:"-5%",
        height:"6%", background:"#FFD700", transform:"rotate(-3deg)" }}/>
    </div>
  );
}

// ─── ADMIN SETUP WIZARD ───────────────────────────────────────────────────────
// Mostrato al primo avvio: imposta la password admin senza mai salvarla in chiaro.
function AdminSetupWizard({ onComplete }) {
  const [pw,  setPw]  = useState("");
  const [pw2, setPw2] = useState("");
  const [err, setErr] = useState(null);
  const [show,setShow]= useState(false);
  const [busy,setBusy]= useState(false);

  const submit = async () => {
    const ve = validatePassword(pw);
    if(ve){ setErr(ve); return; }
    if(pw!==pw2){ setErr("Le password non coincidono"); return; }
    setBusy(true);
    await onComplete(pw);
    setBusy(false);
  };

  return (
    <div style={{ minHeight:"100vh", background:"#0a0a0a", display:"flex",
      alignItems:"center", justifyContent:"center", padding:24, fontFamily:"'Helvetica Neue',sans-serif" }}>
      <div style={{ width:"100%", maxWidth:440, background:"#111", borderRadius:20,
        border:"1px solid #FFD700", padding:"40px 36px", animation:"slideUp 0.3s ease" }}>
        <div style={{ textAlign:"center", marginBottom:32 }}>
          <div style={{ fontSize:40, marginBottom:10 }}>🔐</div>
          <div style={{ fontFamily:"'Arial Black',sans-serif", fontSize:22, color:"#FFD700",
            letterSpacing:"0.06em", marginBottom:8 }}>PRIMO ACCESSO ADMIN</div>
          <div style={{ fontSize:13, color:"#555", lineHeight:1.7 }}>
            Imposta una password sicura per l'account amministratore.<br/>
            Non verrà mai salvata in testo chiaro.
          </div>
        </div>

        <div style={{ marginBottom:16 }}>
          <div style={{ fontSize:12, color:"#888", fontWeight:600, marginBottom:6 }}>Nuova password</div>
          <div style={{ position:"relative" }}>
            <input type={show?"text":"password"} value={pw}
              onChange={e=>{setPw(e.target.value);setErr(null);}}
              placeholder="Min. 6 car., 1 maiuscola, 1 numero, 1 simbolo"
              style={{ width:"100%", padding:"12px 44px 12px 16px", borderRadius:10,
                border:"1.5px solid #1e1e1e", background:"#0a0a0a", color:"#fff",
                fontSize:14, outline:"none", boxSizing:"border-box" }}/>
            <span onClick={()=>setShow(v=>!v)}
              style={{ position:"absolute", right:14, top:"50%", transform:"translateY(-50%)",
                cursor:"pointer", fontSize:16, color:"#555" }}>{show?"🙈":"👁"}</span>
          </div>
        </div>

        <div style={{ marginBottom:20 }}>
          <div style={{ fontSize:12, color:"#888", fontWeight:600, marginBottom:6 }}>Conferma password</div>
          <input type={show?"text":"password"} value={pw2}
            onChange={e=>{setPw2(e.target.value);setErr(null);}}
            onKeyDown={e=>e.key==="Enter"&&submit()}
            placeholder="Ripeti la password"
            style={{ width:"100%", padding:"12px 16px", borderRadius:10,
              border:"1.5px solid #1e1e1e", background:"#0a0a0a", color:"#fff",
              fontSize:14, outline:"none", boxSizing:"border-box" }}/>
        </div>

        {err && (
          <div style={{ fontSize:13, color:"#e74c3c", background:"#1a0000",
            border:"1px solid #3a0000", borderRadius:10, padding:"10px 14px", marginBottom:16 }}>
            ⚠ {err}
          </div>
        )}

        <div style={{ fontSize:11, color:"#333", lineHeight:1.8, marginBottom:20,
          background:"#0a0a0a", borderRadius:8, padding:"10px 14px" }}>
          ✓ Min. 6 caratteri &nbsp;·&nbsp; ✓ 1 lettera maiuscola<br/>
          ✓ 1 numero &nbsp;·&nbsp; ✓ 1 simbolo (es. ! @ # $)
        </div>

        <button onClick={submit} disabled={busy}
          style={{ width:"100%", padding:"14px", background:busy?"#2a2000":"#FFD700",
            color:"#000", border:"none", borderRadius:12,
            fontFamily:"'Arial Black',sans-serif", fontSize:14, fontWeight:700,
            cursor:busy?"not-allowed":"pointer", letterSpacing:"0.06em" }}>
          {busy?"SALVATAGGIO...":"IMPOSTA PASSWORD ADMIN →"}
        </button>
      </div>
    </div>
  );
}

// ─── BACKUP PANEL ─────────────────────────────────────────────────────────────
// Esporta / importa il DB come JSON + cambia password admin.
function BackupPanel({ dbSnapshot, onRestoreDb, onChangeAdminPw, padded }) {
  const [importErr,  setImportErr]  = useState(null);
  const [importOk,   setImportOk]   = useState(false);
  const [oldPw,      setOldPw]      = useState("");
  const [newPw,      setNewPw]      = useState("");
  const [newPw2,     setNewPw2]     = useState("");
  const [pwErr,      setPwErr]      = useState(null);
  const [pwOk,       setPwOk]       = useState(false);
  const [showPw,     setShowPw]     = useState(false);
  const [autoBackup, setAutoBackup] = useState(()=>localStorage.getItem("dino:autoBackup")==="1");

  // Auto-backup: scarica JSON ogni 24h (se abilitato e la tab rimane aperta)
  useEffect(()=>{
    if(!autoBackup) return;
    const do24h = ()=>{
      const last = Number(localStorage.getItem("dino:lastAutoBackup")||0);
      if(Date.now()-last > 86400000) { triggerExport(); localStorage.setItem("dino:lastAutoBackup", Date.now()); }
    };
    do24h();
    const id = setInterval(do24h, 60*60*1000);
    return ()=>clearInterval(id);
  },[autoBackup, dbSnapshot]); // eslint-disable-line

  const triggerExport = () => {
    const payload = { ...dbSnapshot, _exportedAt: new Date().toISOString(), _version:1 };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type:"application/json" });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement("a");
    a.href     = url;
    const d    = new Date(); const dd=String(d.getDate()).padStart(2,"0");
    const mm   = String(d.getMonth()+1).padStart(2,"0"); const yy=d.getFullYear();
    a.download = `dinobarber-backup-${yy}${mm}${dd}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = (e) => {
    const file = e.target.files?.[0];
    if(!file) return;
    setImportErr(null); setImportOk(false);
    const reader = new FileReader();
    reader.onload = async (ev) => {
      try {
        const parsed = JSON.parse(ev.target.result);
        const validated = validateSnap(parsed);
        if(!validated || (validated.users.length===0 && validated.allAppts.length===0)){
          setImportErr("File non valido o vuoto."); return;
        }
        if(!window.confirm(`Ripristinare il backup del ${parsed._exportedAt?.slice(0,10)||"?"} ?`)) return;
        await onRestoreDb(validated);
        setImportOk(true);
      } catch { setImportErr("Errore nel leggere il file JSON."); }
    };
    reader.readAsText(file);
    e.target.value="";
  };

  const handleChangePw = async () => {
    setPwErr(null); setPwOk(false);
    const ve = validatePassword(newPw);
    if(ve){ setPwErr(ve); return; }
    if(newPw!==newPw2){ setPwErr("Le password non coincidono"); return; }
    const err = await onChangeAdminPw(oldPw, newPw);
    if(err){ setPwErr(err); return; }
    setPwOk(true); setOldPw(""); setNewPw(""); setNewPw2("");
  };

  const toggleAutoBackup = () => {
    const next = !autoBackup;
    setAutoBackup(next);
    localStorage.setItem("dino:autoBackup", next?"1":"0");
  };

  const card = (extra={})=>({ background:"#111", border:"1px solid #1e1e1e", borderRadius:16,
    padding:"24px", marginBottom:16, ...extra });
  const label = { fontSize:12, color:"#888", fontWeight:600, marginBottom:6 };
  const inp   = { width:"100%", padding:"11px 14px", borderRadius:10, border:"1.5px solid #1e1e1e",
    background:"#0a0a0a", color:"#fff", fontSize:14, outline:"none", boxSizing:"border-box" };
  const btnY  = { padding:"12px 24px", background:"#FFD700", color:"#000", border:"none",
    borderRadius:10, fontFamily:"'Arial Black',sans-serif", fontSize:13, cursor:"pointer",
    fontWeight:700, letterSpacing:"0.05em" };
  const btnG  = { ...btnY, background:"#1e1e1e", color:"#aaa" };

  return (
    <div style={padded}>
      <div style={{ maxWidth:640 }}>

        {/* ── Esporta backup ── */}
        <div style={card()}>
          <div style={{ fontFamily:"'Arial Black',sans-serif", fontSize:15, color:"#fff", marginBottom:6 }}>
            💾 Esporta backup
          </div>
          <div style={{ fontSize:13, color:"#555", lineHeight:1.8, marginBottom:20 }}>
            Scarica un file <code style={{color:"#FFD700"}}>.json</code> con tutti i dati:
            clienti, appuntamenti, servizi e storico. Salvalo in un posto sicuro.
          </div>
          <div style={{ display:"flex", alignItems:"center", gap:12, flexWrap:"wrap", marginBottom:16 }}>
            <button onClick={triggerExport} style={btnY}>⬇ Scarica backup ora</button>
            <div style={{ display:"flex", alignItems:"center", gap:10 }}>
              <Toggle on={autoBackup} toggle={toggleAutoBackup}/>
              <span style={{ fontSize:13, color:"#555" }}>Backup automatico ogni 24h</span>
            </div>
          </div>
          {autoBackup && (
            <div style={{ fontSize:12, color:"#4CAF50", background:"#071207",
              border:"1px solid #1a3a1a", borderRadius:8, padding:"8px 12px" }}>
              ✓ Backup automatico attivo — verrà scaricato ogni 24h mentre la pagina è aperta.
            </div>
          )}
          <div style={{ marginTop:16, fontSize:12, color:"#333", lineHeight:1.9 }}>
            <div style={{ fontWeight:700, color:"#555", marginBottom:4 }}>Il backup include:</div>
            <div>👤 {(dbSnapshot?.users||[]).length} clienti registrati</div>
            <div>📅 {(dbSnapshot?.allAppts||[]).length} appuntamenti (storico)</div>
            <div>✂ {(dbSnapshot?.services||[]).length} servizi configurati</div>
          </div>
        </div>

        {/* ── Importa / ripristina ── */}
        <div style={card()}>
          <div style={{ fontFamily:"'Arial Black',sans-serif", fontSize:15, color:"#fff", marginBottom:6 }}>
            📂 Importa / ripristina backup
          </div>
          <div style={{ fontSize:13, color:"#555", lineHeight:1.8, marginBottom:16 }}>
            Carica un file di backup <code style={{color:"#FFD700"}}>.json</code> precedentemente esportato
            per ripristinare i dati. I dati attuali verranno sostituiti.
          </div>
          <label style={{ display:"inline-block", ...btnG, cursor:"pointer" }}>
            📁 Scegli file backup
            <input type="file" accept=".json" onChange={handleImport}
              style={{ display:"none" }}/>
          </label>
          {importErr && (
            <div style={{ marginTop:12, fontSize:13, color:"#e74c3c", background:"#1a0000",
              border:"1px solid #3a0000", borderRadius:8, padding:"10px 14px" }}>⚠ {importErr}</div>
          )}
          {importOk && (
            <div style={{ marginTop:12, fontSize:13, color:"#4CAF50", background:"#071207",
              border:"1px solid #1a3a1a", borderRadius:8, padding:"10px 14px" }}>
              ✓ Backup ripristinato con successo!
            </div>
          )}
        </div>

        {/* ── Cambia password admin ── */}
        <div style={card()}>
          <div style={{ fontFamily:"'Arial Black',sans-serif", fontSize:15, color:"#fff", marginBottom:6 }}>
            🔑 Cambia password admin
          </div>
          <div style={{ fontSize:13, color:"#555", lineHeight:1.8, marginBottom:20 }}>
            La password è salvata solo come hash SHA-256 nel browser locale. Mai in testo chiaro.
          </div>
          <div style={{ marginBottom:14 }}>
            <div style={label}>Password attuale</div>
            <div style={{ position:"relative" }}>
              <input type={showPw?"text":"password"} value={oldPw} onChange={e=>{setOldPw(e.target.value);setPwErr(null);}}
                placeholder="••••••••" style={{ ...inp, paddingRight:44 }}/>
              <span onClick={()=>setShowPw(v=>!v)}
                style={{ position:"absolute", right:12, top:"50%", transform:"translateY(-50%)",
                  cursor:"pointer", fontSize:15, color:"#555" }}>{showPw?"🙈":"👁"}</span>
            </div>
          </div>
          <div style={{ marginBottom:14 }}>
            <div style={label}>Nuova password</div>
            <input type={showPw?"text":"password"} value={newPw} onChange={e=>{setNewPw(e.target.value);setPwErr(null);}}
              placeholder="Min. 6 car., 1 maiuscola, 1 numero, 1 simbolo" style={inp}/>
          </div>
          <div style={{ marginBottom:20 }}>
            <div style={label}>Conferma nuova password</div>
            <input type={showPw?"text":"password"} value={newPw2} onChange={e=>{setNewPw2(e.target.value);setPwErr(null);}}
              onKeyDown={e=>e.key==="Enter"&&handleChangePw()}
              placeholder="Ripeti la nuova password" style={inp}/>
          </div>
          {pwErr && (
            <div style={{ marginBottom:14, fontSize:13, color:"#e74c3c", background:"#1a0000",
              border:"1px solid #3a0000", borderRadius:8, padding:"10px 14px" }}>⚠ {pwErr}</div>
          )}
          {pwOk && (
            <div style={{ marginBottom:14, fontSize:13, color:"#4CAF50", background:"#071207",
              border:"1px solid #1a3a1a", borderRadius:8, padding:"10px 14px" }}>✓ Password aggiornata!</div>
          )}
          <button onClick={handleChangePw} style={btnY}>🔐 Aggiorna password</button>
        </div>

      </div>
    </div>
  );
}


export default App
