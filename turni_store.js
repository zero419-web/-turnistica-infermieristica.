/**
 * Turnistica — archivio protetto.
 * IndexedDB contiene solo ciphertext; cifratura e chiave restano nel Service Worker.
 * La copia di trasporto (.turni) usa una passphrase propria, indipendente dal PIN.
 */
import { normalizeState, PRIVATE_CODES } from './turni_model.js';

const DB_NAME = 'PA_Turnistica_v1';
const DB_STORE = 'roster';
const DB_ARCHIVES = 'archives';
const DB_KEY = 'main';
export const MIN_PASSPHRASE = 12;
const KDF_ITERATIONS = 600000;
const BACKUP_AAD = new TextEncoder().encode('panzer-turni-backup:v1');

export class StoreError extends Error {
    constructor(code, message) { super(message); this.code = code; }
}

const openDb = () => new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE);
        if (!db.objectStoreNames.contains(DB_ARCHIVES)) db.createObjectStore(DB_ARCHIVES);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
});

const withStore = async (mode, fn, storeName = DB_STORE) => {
    const db = await openDb();
    try {
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(storeName, mode);
            const result = fn(tx.objectStore(storeName));
            tx.oncomplete = () => resolve(result?.result);
            tx.onerror = tx.onabort = () => reject(tx.error || new StoreError('CONFLICT', 'Salvataggio annullato'));
        });
    } finally {
        db.close();
    }
};

const swCrypto = (message, transfer, wait = 6000) => new Promise((resolve, reject) => {
    const sw = navigator.serviceWorker?.controller;
    if (!sw) return reject(new StoreError('NO_SW', 'Service Worker non attivo: ricarica la pagina'));
    const { port1, port2 } = new MessageChannel();
    const timer = setTimeout(() => { port1.close(); reject(new StoreError('NO_SW', 'Il caveau non risponde: ricarica la pagina')); }, wait);
    port1.onmessage = ({ data }) => {
        clearTimeout(timer);
        port1.close();
        if (data?.ok) return resolve(data);
        reject(data?.error === 'LOCKED'
            ? new StoreError('LOCKED', 'Caveau chiuso')
            : new StoreError('UNREADABLE', 'Dati non leggibili con la chiave di questo caveau'));
    };
    sw.postMessage(message, [port2, ...transfer]);
});

/** @returns {Promise<{state: object|null, rev: number, migrated: boolean}>} */
export async function loadRoster() {
    const rec = await withStore('readonly', (s) => s.get(DB_KEY));
    if (!rec) return { state: null, rev: 0, migrated: false };
    if (rec.sealed !== 1) {
        // Vecchio formato in chiaro: si sigilla subito (sovrascrive il record).
        const state = normalizeState(rec);
        const rev = await saveRoster(state, 0);
        return { state, rev, migrated: true };
    }
    const data = rec.data.slice(0);
    const { data: plain } = await swCrypto({ type: 'TURNI_OPEN', data, iv: rec.iv }, [data]);
    const text = new TextDecoder().decode(plain);
    new Uint8Array(plain).fill(0);
    return { state: normalizeState(JSON.parse(text)), rev: rec.rev, migrated: false };
}

/** Scrive solo se nessun'altra scheda ha salvato dopo `baseRev`. */
export async function saveRoster(state, baseRev) {
    const plain = new TextEncoder().encode(JSON.stringify(state)).buffer;
    const { data, iv } = await swCrypto({ type: 'TURNI_SEAL', data: plain }, [plain]);
    const rev = baseRev + 1;
    let conflict = false;
    await withStore('readwrite', (store) => {
        const req = store.get(DB_KEY);
        req.onsuccess = () => {
            if ((req.result?.rev || 0) !== baseRev) { conflict = true; return; }
            store.put({ sealed: 1, rev, iv, data }, DB_KEY);
        };
    });
    if (conflict) throw new StoreError('CONFLICT', 'Il piano è stato modificato in un’altra scheda');
    return rev;
}

export const deleteRoster = () => withStore('readwrite', (s) => s.delete(DB_KEY));

/**
 * Punti di ripristino cifrati: 'salvato' (tasto Salva) e 'caricato' (tasto Carica).
 * Il salvataggio automatico non li tocca mai.
 */
const SLOT_KEYS = { salvato: 'ultimo-salvato', caricato: 'ultimo-caricato' };

export async function saveSlot(slot, state, screen = null) {
    const plain = new TextEncoder().encode(JSON.stringify(state)).buffer;
    const { data, iv } = await swCrypto({ type: 'TURNI_SEAL', data: plain }, [plain]);
    const savedAt = Date.now();
    await withStore('readwrite', (s) => s.put({ sealed: 1, iv, data, savedAt, screen }, SLOT_KEYS[slot]));
    return savedAt;
}

export async function openSlot(slot) {
    const rec = await withStore('readonly', (s) => s.get(SLOT_KEYS[slot]));
    if (!rec || rec.sealed !== 1) throw new StoreError('FORMAT', 'Copia non trovata');
    const data = rec.data.slice(0);
    const { data: plain } = await swCrypto({ type: 'TURNI_OPEN', data, iv: rec.iv }, [data]);
    const text = new TextDecoder().decode(plain);
    new Uint8Array(plain).fill(0);
    return { state: normalizeState(JSON.parse(text)), screen: rec.screen || null };
}

/** Solo data e ora di ogni copia (0 = non ancora presente). */
export async function slotTimes() {
    const out = {};
    for (const [slot, key] of Object.entries(SLOT_KEYS)) {
        out[slot] = (await withStore('readonly', (s) => s.get(key)))?.savedAt || 0;
    }
    return out;
}

/**
 * Archivi mensili cifrati nel caveau (stessa chiave PIN/Passkey).
 * Solo la caposala con caveau aperto può scrivere/leggere.
 * Chiave: YYYY-MM
 */
export async function sealMonthArchive(stamp, snapshot) {
    if (!/^\d{4}-\d{2}$/.test(stamp)) throw new StoreError('FORMAT', 'Mese non valido');
    const plain = new TextEncoder().encode(JSON.stringify(snapshot)).buffer;
    const { data, iv } = await swCrypto({ type: 'TURNI_SEAL', data: plain }, [plain]);
    const meta = {
        stamp,
        sealed: 1,
        iv,
        data,
        reparto: String(snapshot?.settings?.reparto || snapshot?.archive?.reparto || '').slice(0, 80),
        people: Array.isArray(snapshot?.people) ? snapshot.people.length : 0,
        savedAt: Date.now()
    };
    await withStore('readwrite', (s) => s.put(meta, stamp), DB_ARCHIVES);
    return { stamp, savedAt: meta.savedAt, reparto: meta.reparto, people: meta.people };
}

export async function openMonthArchive(stamp) {
    const rec = await withStore('readonly', (s) => s.get(stamp), DB_ARCHIVES);
    if (!rec || rec.sealed !== 1) throw new StoreError('FORMAT', 'Archivio mese non trovato');
    const data = rec.data.slice(0);
    const { data: plain } = await swCrypto({ type: 'TURNI_OPEN', data, iv: rec.iv }, [data]);
    const text = new TextDecoder().decode(plain);
    new Uint8Array(plain).fill(0);
    return normalizeState(JSON.parse(text));
}

/** Elenco leggero (senza ciphertext) per ripresa. */
export async function listMonthArchives() {
    const db = await openDb();
    try {
        const out = await new Promise((resolve, reject) => {
            const tx = db.transaction(DB_ARCHIVES, 'readonly');
            const store = tx.objectStore(DB_ARCHIVES);
            const items = [];
            const req = store.openCursor();
            req.onsuccess = () => {
                const c = req.result;
                if (!c) return;
                const v = c.value || {};
                items.push({
                    stamp: c.key,
                    reparto: v.reparto || '',
                    people: v.people || 0,
                    savedAt: v.savedAt || 0
                });
                c.continue();
            };
            req.onerror = () => reject(req.error);
            tx.oncomplete = () => resolve(items);
            tx.onerror = tx.onabort = () => reject(tx.error || new StoreError('CONFLICT', 'Lettura archivi annullata'));
        });
        return out.sort((a, b) => String(b.stamp).localeCompare(String(a.stamp)));
    } finally {
        db.close();
    }
}

export async function deleteMonthArchive(stamp) {
    await withStore('readwrite', (s) => s.delete(stamp), DB_ARCHIVES);
}

/* ---------- Registro delle modifiche (cifrato; «Carica» non lo riporta indietro) ---------- */
const LOG_KEY = 'registro';
export const LOG_MAX = 5000;

export async function readLog() {
    const rec = await withStore('readonly', (s) => s.get(LOG_KEY));
    if (!rec) return [];
    const data = rec.data.slice(0);
    const { data: plain } = await swCrypto({ type: 'TURNI_OPEN', data, iv: rec.iv }, [data]);
    const list = JSON.parse(new TextDecoder().decode(plain));
    new Uint8Array(plain).fill(0);
    return list;
}

/** Aggiunge in coda; se il registro non si apre, non viene sovrascritto. */
export function appendLog(entries) {
    if (!entries.length) return Promise.resolve();
    return navigator.locks.request('turni-registro', async () => {
        const list = await readLog();
        const t = Date.now();
        for (const e of entries) {
            const last = list[list.length - 1];
            // una nota scritta a più riprese conta una volta sola
            if (e.kind === 'nota' && last?.kind === 'nota' && last.name === e.name && t - last.t < 300000) continue;
            list.push({ t, ...e });
        }
        const plain = new TextEncoder().encode(JSON.stringify(list.slice(-LOG_MAX))).buffer;
        const { data, iv } = await swCrypto({ type: 'TURNI_SEAL', data: plain }, [plain]);
        await withStore('readwrite', (s) => s.put({ sealed: 1, iv, data }, LOG_KEY));
    });
}

/** Data dell'ultima copia .turni scaricata (0 = mai). Non contiene dati del piano. */
export const lastBackupAt = async () => (await withStore('readonly', (s) => s.get('ultima-copia-turni')))?.at || 0;
export const markBackup = () => withStore('readwrite', (s) => s.put({ at: Date.now() }, 'ultima-copia-turni'));

/** Riconferma del PIN nel Service Worker. @returns {Promise<{valid:boolean, wiped:boolean, attemptsLeft:number}>} */
export async function verifyPin(pin) {
    const buffer = new TextEncoder().encode(pin).buffer;
    return swCrypto({ type: 'VERIFY_PIN', pinBuffer: buffer }, [buffer], 30000);
}

/* ---------- Smart Upload verso la sede ---------- */
/** Nome, giorno e codice esatto del mese (la sede paga gli stipendi); nessuna nota. */
export function uploadPayload(state, mese) {
    return {
        tipo: 'turni',
        reparto: (state.settings.reparto || '').trim() || 'Reparto non indicato',
        mese,
        operatori: state.people.map(({ id, name }) => ({
            nome: name,
            turni: Object.fromEntries(Object.entries(state.shifts[id] || {})
                .filter(([day]) => day.startsWith(mese))
                .sort())
        }))
    };
}

/** Finché c'è una sessione di invio, un battito ogni 20 secondi impedisce al browser di addormentare il Service Worker. */
let heartbeat = null;
function keepUploadAlive(reply) {
    if (reply?.attivo && !heartbeat) {
        heartbeat = setInterval(async () => {
            const r = await swCrypto({ type: 'TURNI_UPLOAD_KEEP' }, []).catch(() => null);
            if (!r?.attivo) { clearInterval(heartbeat); heartbeat = null; }
        }, 20000);
    }
    return reply;
}

/**
 * Smart Upload generico, riusabile per qualunque modulo: il Service Worker trattiene la richiesta,
 * la cifra e la spedisce. body: testo, Blob o ArrayBuffer (fino a 4 MB).
 */
export async function panzerSubmit(key, body, { once = false, amend = false } = {}) {
    // Senza un Service Worker che la trattiene, la richiesta andrebbe in rete in chiaro: non si parte.
    if (!navigator.serviceWorker?.controller || !(await sentRaw()).ingresso) {
        throw new Error('Invio non disponibile: chiudi e riapri l’app');
    }
    const reply = await fetch(new URL('../api/submit-modulo', import.meta.url), {
        method: 'POST', body, cache: 'no-store',
        headers: { 'X-Panzer-Key': key, 'X-Panzer-Once': once ? '1' : '0', 'X-Panzer-Amend': amend ? '1' : '0' }
    });
    const answer = await reply.json().catch(() => ({}));
    if (reply.status === 423) throw new Error('Caveau chiuso: sblocca con il PIN');
    if (![200, 202, 409].includes(reply.status)) throw new Error('Invio non riuscito');
    keepUploadAlive(await swCrypto({ type: 'TURNI_UPLOAD_KEEP' }, []).catch(() => null));
    return answer;
}

export async function queueUpload(state, mese, rettifica = false) {
    const answer = await panzerSubmit(mese, JSON.stringify(uploadPayload(state, mese)), { once: true, amend: rettifica });
    return { outcome: answer.status === 'CLOSED' ? 'chiuso' : answer.unchanged ? 'invariato' : 'in-coda' };
}

/** La coda è condivisa: la turnistica mostra solo i propri invii, che hanno per chiave il mese. */
const MESE = /^\d{4}-\d{2}$/;
const onlyMonths = (reply) => {
    if (!reply?.pending) return reply;
    const times = Object.entries(reply.sentAt || {}).filter(([k]) => MESE.test(k)).map(([, at]) => at);
    return {
        ...reply,
        pending: reply.pending.filter((k) => MESE.test(k)),
        sent: reply.sent?.filter((e) => MESE.test(e.mese)),
        lastAt: reply.sentAt ? Math.max(0, ...times) : reply.lastAt
    };
};
const sentRaw = () => swCrypto({ type: 'TURNI_UPLOAD_FLUSH', soloLettura: true }, []);

export const flushUploads = async (dettagli = false) => onlyMonths(keepUploadAlive(await swCrypto({ type: 'TURNI_UPLOAD_FLUSH', dettagli }, [], 60000)));

// Pagina ricaricata (per esempio dopo il blocco): riprende il battito se una sessione è ancora aperta.
navigator.serviceWorker?.ready.then(() => swCrypto({ type: 'TURNI_UPLOAD_KEEP' }, [])).then(keepUploadAlive).catch(() => {});

/** Ricevute già in memoria, senza toccare la rete. */
export const sentUploads = async () => onlyMonths(await swCrypto({ type: 'TURNI_UPLOAD_FLUSH', dettagli: true, soloLettura: true }, []));

/* ---------- Orologio e invio automatico ---------- */
const getMeta = async (key) => withStore('readonly', (s) => s.get(key));
const putMeta = (key, value) => withStore('readwrite', (s) => s.put(value, key));
const CLOCK_TOLERANCE = 5 * 60 * 1000;

/**
 * Il dispositivo non può impedire di cambiare l'ora: qui lo si rileva.
 * Con la rete fa fede l'ora del server; senza, non si torna sotto la più alta già vista.
 * @returns {Promise<{now: number, drift: number, source: 'server'|'locale'}>} drift > 0 = orologio avanti
 */
export async function checkClock() {
    let server = 0;
    try { server = (await swCrypto({ type: 'TURNI_SERVER_TIME' }, [], 8000)).now; } catch (_) {}
    const device = Date.now();
    const seen = (await getMeta('orologio'))?.max || 0;
    const now = server || Math.max(device, seen);
    const diff = device - now;
    await putMeta('orologio', { max: server || Math.max(device, seen) });
    return { now, drift: Math.abs(diff) > CLOCK_TOLERANCE ? diff : 0, source: server ? 'server' : 'locale' };
}

export const AUTO_SEND_MS = 30 * 86400000;
export const autoSendAt = async () => (await getMeta('invio-automatico'))?.at || 0;
export const setAutoSendAt = (at) => putMeta('invio-automatico', { at });

const b64 = (bytes) => {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
};
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

const deriveKey = async (passphrase, salt, iterations) => {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base,
        { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
};

export async function exportBackup(state, passphrase) {
    if (passphrase.length < MIN_PASSPHRASE) throw new StoreError('WEAK', `Servono almeno ${MIN_PASSPHRASE} caratteri`);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(passphrase, salt, KDF_ITERATIONS);
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: BACKUP_AAD }, key,
        new TextEncoder().encode(JSON.stringify(state)));
    return JSON.stringify({ format: 'panzer-turni-backup', version: 1, kdf: 'PBKDF2-SHA256', iterations: KDF_ITERATIONS,
        cipher: 'AES-256-GCM', salt: b64(salt), iv: b64(iv), data: b64(new Uint8Array(ct)) });
}

export async function importBackup(text, passphrase) {
    let f;
    try { f = JSON.parse(text); } catch (_) { f = null; }
    if (f?.format !== 'panzer-turni-backup' || f.version !== 1) throw new StoreError('FORMAT', 'Il file non è una copia .turni valida');
    if (!Number.isInteger(f.iterations) || f.iterations < 100000 || f.iterations > 5000000) throw new StoreError('FORMAT', 'Parametri del file non validi');
    let plain;
    try {
        const key = await deriveKey(passphrase, unb64(f.salt), f.iterations);
        plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(f.iv), additionalData: BACKUP_AAD }, key, unb64(f.data));
    } catch (_) {
        throw new StoreError('PASSPHRASE', 'Passphrase errata o file alterato');
    }
    return normalizeState(JSON.parse(new TextDecoder().decode(plain)));
}

/* ---------- Consultazione (username/password, sola lettura a caveau chiuso) ---------- */
const VIEW_DB = 'PA_Turnistica_view_v1';
const VIEW_STORE = 'access';
const VIEW_KEY = 'main';
const VIEW_AAD = new TextEncoder().encode('panzer-turni-view:v1');
const VIEW_ITER = 310000;
export const MIN_VIEW_PASSWORD = 6;

const openViewDb = () => new Promise((resolve, reject) => {
    const req = indexedDB.open(VIEW_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(VIEW_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
});

const withViewStore = async (mode, fn) => {
    const db = await openViewDb();
    try {
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(VIEW_STORE, mode);
            const result = fn(tx.objectStore(VIEW_STORE));
            tx.oncomplete = () => resolve(result?.result);
            tx.onerror = tx.onabort = () => reject(tx.error || new StoreError('CONFLICT', 'Operazione consultazione annullata'));
        });
    } finally {
        db.close();
    }
};

const getViewRec = async () => (await withViewStore('readonly', (s) => s.get(VIEW_KEY))) || { viewers: {}, sealed: null };

/** Snapshot pubblica senza note operative né motivo delle assenze riservate (privacy). */
export function viewSnapshotFromState(state) {
    const base = normalizeState(state);
    return {
        version: base.version,
        people: base.people.map((p) => ({ id: p.id, name: p.name })),
        shifts: Object.fromEntries(Object.entries(base.shifts).map(([id, days]) => [id,
            Object.fromEntries(Object.entries(days).map(([d, c]) => [d, PRIVATE_CODES.includes(c) ? 'A' : c]))])),
        notes: {},
        settings: base.settings,
        updatedAt: base.updatedAt,
        publishedAt: Date.now()
    };
}

/** Assicura un viewSecret nel piano (solo caveau aperto / stato in chiaro in RAM). */
export function ensureViewSecret(state) {
    if (state.viewSecret && typeof state.viewSecret === 'string' && state.viewSecret.length >= 40) return state;
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    state.viewSecret = b64(bytes);
    bytes.fill(0);
    return state;
}

/**
 * Pubblica/aggiorna copia sola lettura.
 * `viewerOps`: [{ username, displayName?, password?, remove? }]
 * - password obbligatoria solo per utenti nuovi o cambio password
 * - gli wrap esistenti restano validi (stesso viewSecret nel caveau)
 */
export async function publishViewAccess(state, viewerOps = null) {
    ensureViewSecret(state);
    const viewSecret = unb64(state.viewSecret);
    const prev = await getViewRec();
    const viewers = { ...(prev.viewers || {}) };

    if (Array.isArray(viewerOps)) {
        for (const op of viewerOps) {
            const uname = String(op.username || '').trim().toLowerCase();
            if (!uname || uname.length < 2 || uname.length > 40) continue;
            if (op.remove) {
                delete viewers[uname];
                continue;
            }
            const password = typeof op.password === 'string' ? op.password : '';
            const prevV = viewers[uname];
            if (!prevV && !password) throw new StoreError('WEAK', `Imposta una password per «${uname}»`);
            if (password && password.length < MIN_VIEW_PASSWORD) {
                throw new StoreError('WEAK', `Password di «${uname}»: minimo ${MIN_VIEW_PASSWORD} caratteri`);
            }
            if (password) {
                const salt = crypto.getRandomValues(new Uint8Array(16));
                const wrapSalt = crypto.getRandomValues(new Uint8Array(16));
                const key = await deriveKey(password, salt, VIEW_ITER);
                const wrapKey = await deriveKey(password, wrapSalt, VIEW_ITER);
                const verifier = await crypto.subtle.encrypt(
                    { name: 'AES-GCM', iv: new Uint8Array(12), additionalData: VIEW_AAD },
                    key,
                    new TextEncoder().encode('panzer-view-ok')
                );
                const wrapIv = crypto.getRandomValues(new Uint8Array(12));
                const wrapped = await crypto.subtle.encrypt(
                    { name: 'AES-GCM', iv: wrapIv, additionalData: VIEW_AAD },
                    wrapKey,
                    viewSecret
                );
                viewers[uname] = {
                    displayName: String(op.displayName || prevV?.displayName || uname).slice(0, 60),
                    salt: b64(salt),
                    wrapSalt: b64(wrapSalt),
                    wrapIv: b64(wrapIv),
                    wrappedKey: b64(new Uint8Array(wrapped)),
                    verifier: b64(new Uint8Array(verifier)),
                    iterations: VIEW_ITER
                };
            } else if (op.displayName && prevV) {
                prevV.displayName = String(op.displayName).slice(0, 60);
            }
        }
        // Se il secret è nuovo rispetto ai wrap vecchi, i wrap vecchi non aprono più:
        // in quel caso serve password per ogni utente rimasto. Rilevato a login.
    }

    const snap = viewSnapshotFromState(state);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const secretKey = await crypto.subtle.importKey('raw', viewSecret, { name: 'AES-GCM' }, false, ['encrypt']);
    const ct = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: VIEW_AAD },
        secretKey,
        new TextEncoder().encode(JSON.stringify(snap))
    );
    viewSecret.fill(0);

    const rec = {
        viewers,
        sealed: { iv: b64(iv), data: b64(new Uint8Array(ct)), publishedAt: Date.now() }
    };
    await withViewStore('readwrite', (s) => s.put(rec, VIEW_KEY));
    return { count: Object.keys(viewers).length, publishedAt: rec.sealed.publishedAt };
}

/** Dopo cambio viewSecret nel caveau, re-wrappa tutti gli utenti (password obbligatorie). */
export async function rewrapAllViewers(state, passwordsByUser) {
    ensureViewSecret(state);
    const ops = Object.entries(passwordsByUser || {}).map(([username, password]) => ({ username, password }));
    // Svuota wrap e ripubblica
    await withViewStore('readwrite', (s) => s.put({ viewers: {}, sealed: null }, VIEW_KEY));
    return publishViewAccess(state, ops);
}

export async function listViewAccounts() {
    const rec = await getViewRec();
    return Object.entries(rec.viewers || {}).map(([username, v]) => ({
        username,
        displayName: v.displayName || username,
        hasAccess: !!(rec.sealed && v.wrappedKey)
    }));
}

export async function openViewAs(username, password) {
    const uname = String(username || '').trim().toLowerCase();
    const rec = await getViewRec();
    const v = rec.viewers?.[uname];
    if (!v || !rec.sealed) throw new StoreError('AUTH', 'Credenziali non valide o nessuna pubblicazione');
    if (!password) throw new StoreError('AUTH', 'Inserisci la password');
    try {
        const key = await deriveKey(password, unb64(v.salt), v.iterations || VIEW_ITER);
        await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: new Uint8Array(12), additionalData: VIEW_AAD },
            key,
            unb64(v.verifier)
        );
        const wrapKey = await deriveKey(password, unb64(v.wrapSalt), v.iterations || VIEW_ITER);
        const secretBuf = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: unb64(v.wrapIv), additionalData: VIEW_AAD },
            wrapKey,
            unb64(v.wrappedKey)
        );
        const secretKey = await crypto.subtle.importKey('raw', secretBuf, { name: 'AES-GCM' }, false, ['decrypt']);
        const plain = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: unb64(rec.sealed.iv), additionalData: VIEW_AAD },
            secretKey,
            unb64(rec.sealed.data)
        );
        new Uint8Array(secretBuf).fill(0);
        const state = normalizeState(JSON.parse(new TextDecoder().decode(plain)));
        return {
            state,
            username: uname,
            displayName: v.displayName || uname,
            publishedAt: rec.sealed.publishedAt
        };
    } catch (e) {
        if (e instanceof StoreError) throw e;
        throw new StoreError('AUTH', 'Username o password non validi');
    }
}

export async function clearViewAccess() {
    await withViewStore('readwrite', (s) => s.delete(VIEW_KEY));
}
