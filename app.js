import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  initializeFirestore, getFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, setDoc, updateDoc, deleteDoc, onSnapshot
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

const $ = id => document.getElementById(id);
const KEY = "handleliste-kode";
const CODE_RE = /^[a-z0-9]{20,64}$/i;
const CHECK_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3L13 4.5" fill="none" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const state = { items: [], loaded: false, editingId: null, code: null, unsub: null };
let db = null;

// ---------- hjelpere ----------
function showNotice(text) { const n = $("notice"); n.textContent = text; n.hidden = false; }
function hideNotice() { $("notice").hidden = true; }

let toastTimer = null, undoFn = null;
function showToast(text, undo) {
  $("toastText").textContent = text;
  undoFn = undo || null;
  $("toastUndo").hidden = !undo;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").hidden = true; undoFn = null; }, 5000);
}
$("toastUndo").addEventListener("click", () => {
  if (undoFn) undoFn();
  undoFn = null;
  $("toast").hidden = true;
});

function handleError(e) {
  if (e && e.code === "permission-denied") {
    showNotice("Databasen sa nei. Sjekk at reglene fra veiledningen er lagt inn i Firestore.");
  } else {
    showNotice("Endringen ble ikke lagret. Sjekk nettet og prøv igjen.");
  }
}
// Med lokal lagring vises endringen med en gang, og sendes når nettet er der.
const write = p => { p.catch(handleError); };

const itemsCol = () => collection(db, "lists", state.code, "items");
const itemRef = id => doc(db, "lists", state.code, "items", id);

function newCode() {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
}
function saveCode(code) { try { localStorage.setItem(KEY, code); } catch (e) {} }
function readCode() {
  const h = location.hash.slice(1).trim();
  if (CODE_RE.test(h)) {
    saveCode(h);
    history.replaceState(null, "", location.pathname + location.search);
    return h;
  }
  try { return localStorage.getItem(KEY); } catch (e) { return null; }
}

// ---------- visning ----------
function showSetup() {
  $("setup").hidden = false;
  $("main").hidden = true;
  $("addbar").hidden = true;
  $("toolbar").hidden = true;
  $("count").textContent = "";
}

function openList(code) {
  if (state.unsub) state.unsub();
  state.code = code; state.items = []; state.loaded = false;
  saveCode(code);
  $("setup").hidden = true;
  $("main").hidden = false;
  $("addbar").hidden = false;
  $("toolbar").hidden = false;
  $("count").textContent = "Henter listen …";
  hideNotice();

  state.unsub = onSnapshot(itemsCol(), snap => {
    state.loaded = true;
    state.items = snap.docs.map(d => Object.assign({ id: d.id }, d.data()));
    render();
  }, err => {
    state.loaded = true;
    handleError(err);
    render();
  });
}

function render() {
  if (state.editingId) return; // ikke forstyrr den som skriver
  const open = state.items.filter(i => !i.done).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  const done = state.items.filter(i => i.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));

  if (state.loaded) {
    $("count").textContent = open.length === 0 ? "Ingenting igjen å handle"
      : open.length === 1 ? "1 ting igjen" : open.length + " ting igjen";
  }
  $("open").replaceChildren(...open.map(rowFor));
  $("empty").hidden = !state.loaded || open.length > 0 || done.length > 0;
  $("basket").hidden = done.length === 0;
  $("basketTitle").textContent = "I kurven (" + done.length + ")";
  $("done").replaceChildren(...done.map(rowFor));
  resetClearBtn();
}

function rowFor(it) {
  const li = document.createElement("li");
  li.className = "row" + (it.done ? " is-done" : "");
  li.dataset.id = it.id;

  const check = document.createElement("button");
  check.type = "button"; check.className = "check"; check.innerHTML = CHECK_SVG;
  check.setAttribute("aria-pressed", it.done ? "true" : "false");
  check.setAttribute("aria-label", (it.done ? "Flytt tilbake til listen: " : "Merk som kjøpt: ") + (it.name || ""));
  check.addEventListener("click", () => toggle(it));

  const label = document.createElement("button");
  label.type = "button"; label.className = "label";
  const nm = document.createElement("span"); nm.textContent = it.name || "";
  label.appendChild(nm);
  if (it.qty) { const q = document.createElement("span"); q.className = "qty"; q.textContent = it.qty; label.appendChild(q); }
  label.setAttribute("aria-label", "Endre " + (it.name || ""));
  label.addEventListener("click", () => startEdit(li, it));

  const del = document.createElement("button");
  del.type = "button"; del.className = "del"; del.textContent = "×";
  del.setAttribute("aria-label", "Slett " + (it.name || ""));
  del.addEventListener("click", () => remove(it));

  li.append(check, label, del);
  return li;
}

// ---------- handlinger ----------
function add(name, qty) {
  const existing = state.items.find(i => (i.name || "").toLowerCase() === name.toLowerCase());
  if (existing) {
    const changes = {};
    if (existing.done) { changes.done = false; changes.createdAt = Date.now(); }
    if (qty && qty !== existing.qty) changes.qty = qty;
    if (Object.keys(changes).length) write(updateDoc(itemRef(existing.id), changes));
    requestAnimationFrame(() => flash(existing.id));
    return;
  }
  write(setDoc(doc(itemsCol()), { name, qty, done: false, createdAt: Date.now() }));
}

function flash(id) {
  const li = document.querySelector('.row[data-id="' + CSS.escape(id) + '"]');
  if (!li) return;
  li.classList.remove("flash"); void li.offsetWidth; li.classList.add("flash");
  li.scrollIntoView({ block: "nearest" });
}

function toggle(it) {
  write(updateDoc(itemRef(it.id), it.done
    ? { done: false, createdAt: Date.now() }
    : { done: true, doneAt: Date.now() }));
}

function remove(it) {
  const { id, ...body } = it;
  write(deleteDoc(itemRef(id)));
  showToast("«" + (it.name || "") + "» er slettet.", () => write(setDoc(itemRef(id), body)));
}

function startEdit(li, it) {
  if (state.editingId) return;
  state.editingId = it.id;
  const label = li.querySelector(".label");
  const box = document.createElement("div"); box.className = "edit";
  const n = document.createElement("input"); n.className = "e-name"; n.maxLength = 80; n.value = it.name || ""; n.setAttribute("aria-label", "Vare");
  const q = document.createElement("input"); q.className = "e-qty"; q.maxLength = 20; q.value = it.qty || ""; q.placeholder = "Antall"; q.setAttribute("aria-label", "Antall");
  const btns = document.createElement("div"); btns.className = "btns";
  const save = document.createElement("button"); save.type = "button"; save.className = "btn small"; save.textContent = "Lagre";
  const cancel = document.createElement("button"); cancel.type = "button"; cancel.className = "btn ghost small"; cancel.textContent = "Avbryt";
  btns.append(save, cancel);
  box.append(n, q, btns);
  label.replaceWith(box);
  li.querySelector(".del").hidden = true;
  n.focus(); n.select();

  const finish = () => { state.editingId = null; render(); };
  const doSave = () => {
    const name = n.value.trim(), qty = q.value.trim();
    if (!name) { n.focus(); return; }
    if (name !== it.name || qty !== (it.qty || "")) write(updateDoc(itemRef(it.id), { name, qty }));
    finish();
  };
  save.addEventListener("click", doSave);
  cancel.addEventListener("click", finish);
  box.addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); doSave(); }
    if (e.key === "Escape") { e.preventDefault(); finish(); }
  });
}

let armed = false, armTimer = null;
function resetClearBtn() { armed = false; clearTimeout(armTimer); $("clearDone").textContent = "Fjern alt i kurven"; }
$("clearDone").addEventListener("click", () => {
  const done = state.items.filter(i => i.done);
  if (!done.length) return;
  if (!armed) {
    armed = true;
    $("clearDone").textContent = "Trykk igjen for å fjerne " + done.length;
    armTimer = setTimeout(resetClearBtn, 3500);
    return;
  }
  resetClearBtn();
  done.forEach(it => write(deleteDoc(itemRef(it.id))));
});

$("addForm").addEventListener("submit", e => {
  e.preventDefault();
  const name = $("aName").value.trim(), qty = $("aQty").value.trim();
  if (!name) { $("aName").focus(); return; }
  add(name, qty);
  $("aName").value = ""; $("aQty").value = "";
  $("aName").focus();
});

$("share").addEventListener("click", async () => {
  const url = location.origin + location.pathname + "#" + state.code;
  if (navigator.share) {
    try { await navigator.share({ title: "Handleliste", text: "Bli med på handlelisten vår", url }); return; }
    catch (e) { if (e && e.name === "AbortError") return; }
  }
  try { await navigator.clipboard.writeText(url); showToast("Lenken er kopiert. Send den til den du vil dele med."); }
  catch (e) { showToast(url); }
});

$("switch").addEventListener("click", () => {
  if (!confirm("Bytte liste? Denne listen blir liggende, og du kommer tilbake til den med lenken.")) return;
  if (state.unsub) state.unsub();
  state.unsub = null; state.code = null;
  try { localStorage.removeItem(KEY); } catch (e) {}
  showSetup();
});

$("newList").addEventListener("click", () => openList(newCode()));
$("joinForm").addEventListener("submit", e => {
  e.preventDefault();
  const raw = $("joinCode").value.trim();
  const code = raw.includes("#") ? raw.split("#").pop() : raw;
  if (!CODE_RE.test(code)) { showNotice("Fant ingen gyldig kode. Lim inn hele lenken du fikk."); return; }
  $("joinCode").value = "";
  openList(code);
});

window.addEventListener("offline", () => showNotice("Du er uten nett. Endringene lagres på telefonen og sendes når nettet er tilbake."));
window.addEventListener("online", hideNotice);

// ---------- oppstart ----------
if (!firebaseConfig.apiKey || firebaseConfig.apiKey.startsWith("LIM")) {
  showNotice("Databasen er ikke koblet til ennå. Lim inn oppsettet fra Firebase i firebase-config.js.");
} else {
  const app = initializeApp(firebaseConfig);
  try {
    db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
  } catch (e) {
    db = getFirestore(app);
  }
  const code = readCode();
  if (code && CODE_RE.test(code)) openList(code); else showSetup();
  if (!navigator.onLine) showNotice("Du er uten nett. Endringene lagres på telefonen og sendes når nettet er tilbake.");
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
