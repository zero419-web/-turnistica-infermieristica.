/**
 * 🩺 Turnistica Infermieristica — interfaccia (caveau-gated).
 * Dati: turni_model.js · Archivio cifrato: turni_store.js
 * A caveau chiuso lo stato in memoria e il DOM vengono svuotati.
 */
import * as M from './turni_model.js';
import * as Store from './turni_store.js';

const WD = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];
const $ = (id) => document.getElementById(id);

const h = (tag, props = {}, ...children) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else if (k.includes('-') || k === 'role' || k === 'for') el.setAttribute(k, v);
        else el[k] = v;
    }
    el.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
    return el;
};

const download = (name, text, type) => {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = h('a', { href: url, download: name });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
};

export function initTurnistica(opts = {}) {
    const isUnlocked = opts.isUnlocked || (() => true);
    const log = opts.log || (() => {});
    const toast = opts.toast || (() => {});

    const now = new Date();
    let state = null;          // null = chiuso o non caricato
    let rev = 0;
    let logged = null;         // ultimo piano già annotato nel registro
    let loadNote = '';         // origine del caricamento da annotare
    let epoch = 0;             // cambia a ogni blocco: invalida le operazioni in volo
    let loading = false;
    let saving = null;
    let pending = false;
    let notesTimer = null;
    let brush = 'M';
    let readOnly = false;
    let viewUser = null; // { username, displayName, publishedAt } in consultazione
    let view = matchMedia('(max-width: 700px)').matches ? 'person' : 'team';
    let year = now.getFullYear();
    let month = now.getMonth();
    let activeId = null;
    let painting = false;
    let undo = [];
    let redo = [];

    if (!$('TU-board')) return { setUnlocked() {}, async reload() {}, async save() { return false; }, isDirty: () => false };

    const days = () => M.monthDays(year, month);
    const person = () => state?.people.find((p) => p.id === activeId) || null;
    const status = (text, kind = '') => { const el = $('TU-save-status'); el.textContent = text; el.dataset.kind = kind; };

    const ready = () => {
        if (readOnly) { toast('Solo consultazione: le modifiche le fa il capo sala', false); return false; }
        if (!isUnlocked()) { toast('Caveau chiuso: sblocca con PIN o Passkey', false); return false; }
        if (!state) { toast('Piano non ancora caricato', false); return false; }
        return true;
    };

    /* ---------- salvataggio automatico (solo caveau aperto / caposala) ---------- */
    let lastAutoArchiveStamp = '';
    const autoArchiveMonth = async () => {
        if (!state || readOnly || !isUnlocked()) return;
        const st = stamp();
        try {
            const snap = M.monthSnapshot(state, year, month);
            await Store.sealMonthArchive(st, snap);
            lastAutoArchiveStamp = st;
        } catch (err) {
            log(`🩺 [ TURNISTICA ] Archivio mese automatico: ${err.message}`, 'warn');
        }
    };

    const persist = () => {
        if (readOnly || !isUnlocked() || !state) return Promise.resolve(false);
        pending = true;
        status('Salvataggio e cifratura…');
        if (!saving) {
            const mine = epoch;
            saving = (async () => {
                try {
                    while (pending && state && mine === epoch) {
                        pending = false;
                        state.updatedAt = Date.now();
                        const snapshot = structuredClone(state);
                        const next = await Store.saveRoster(state, rev);
                        try {
                            const changes = logged ? M.diffStates(logged, snapshot) : [];
                            if (loadNote) changes.unshift({ kind: 'caricamento', name: loadNote });
                            await Store.appendLog(changes);
                            logged = snapshot;
                            loadNote = '';
                        } catch (logErr) {
                            toast(`Registro non aggiornato: ${logErr.message}`, false);
                        }
                        if (mine !== epoch) return true;
                        rev = next;
                        try {
                            Store.ensureViewSecret(state);
                            await Store.publishViewAccess(state, null);
                        } catch (pubErr) {
                            log(`🩺 [ TURNISTICA ] Pubblicazione consultazione: ${pubErr.message}`, 'warn');
                        }
                        // Ogni salvataggio della caposala aggiorna anche l'archivio del mese in caveau
                        await autoArchiveMonth();
                    }
                    status(`Salvato e cifrato alle ${new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}`, 'ok');
                    return true;
                } catch (err) {
                    status(`NON salvato: ${err.message}`, 'err');
                    toast(err.message, false);
                    log(`🩺 [ TURNISTICA ] Salvataggio fallito (${err.code || err.name})`, 'error');
                    if (err.code === 'CONFLICT' && mine === epoch) { state = null; await load(); }
                    return false;
                } finally {
                    saving = null;
                }
            })();
        }
        return saving;
    };

    /** Salvataggio esplicito (tasto Salva): forza flush note + cifratura. */
    async function saveNow() {
        if (!ready()) return;
        if (notesTimer) { clearTimeout(notesTimer); notesTimer = null; }
        const mine = epoch;
        const copy = structuredClone(state); // il piano com'è nel momento in cui premi Salva
        const screen = { year, month, view, activeId };
        const ok = await persist();
        if (!ok || mine !== epoch) return;
        try {
            await Store.saveSlot('salvato', copy, screen);
            toast('Salvato: ora lo ritrovi in Carica → Ultimo salvato', true);
        } catch (err) { toast(`Copia «Ultimo salvato» non riuscita: ${err.message}`, false); }
    }

    /** Caricamento totale, come in un videogioco: il piano è sostituito e non si torna indietro. */
    async function applyLoaded(next, mine, screen = null, source = 'da file .turni') {
        if (saving) await saving;
        if (mine !== epoch) return;
        if (!state) { await Store.deleteRoster(); rev = 0; }
        else {
            // gli account di consultazione restano quelli attuali
            if (state.viewSecret) next.viewSecret = state.viewSecret;
        }
        state = next;
        loadNote = source;
        const copy = structuredClone(next);
        clearTimeout(notesTimer);
        notesTimer = null;
        undo = [];
        redo = [];
        if (screen) ({ year, month, view, activeId } = screen);
        else activeId = null;
        hideBroken();
        const done = persist();
        render();
        if (!(await done) || mine !== epoch) return;
        try {
            await Store.saveSlot('caricato', copy, screen);
            toast('Piano caricato', true);
        } catch (err) { toast(`Copia «Ultimo caricato» non riuscita: ${err.message}`, false); }
    }

    async function showLog() {
        if (!ready()) return;
        const mine = epoch;
        let list;
        try { if (saving) await saving; list = await Store.readLog(); }
        catch (err) { return toast(err.message, false); }
        if (mine !== epoch) return;
        list.reverse();
        const code = (c) => c || 'vuoto';
        const day = (iso) => M.fromISO(iso).toLocaleDateString('it-IT');
        const text = (e) => ({
            turno: () => `${e.name}, ${day(e.date)}: ${code(e.from)} → ${code(e.to)}`,
            aggiunto: () => `Aggiunto operatore ${e.name}`,
            rimosso: () => `Rimosso operatore ${e.name}`,
            rinominato: () => `${e.from} rinominato in ${e.name}`,
            nota: () => `Modificata la nota di ${e.name}`,
            impostazione: () => `Modificato: ${e.name}`,
            caricamento: () => `📂 Caricato: ${e.name}`,
            avviso: () => e.name
        })[e.kind]?.() || e.kind;
        const box = h('ul', { id: 'TU-log', style: 'max-height:50vh;overflow:auto;margin:0;padding:0;list-style:none' });
        const names = [...new Set(list.filter((e) => e.kind === 'turno').map((e) => e.name))].sort();
        const fill = (who) => {
            const rows = list.filter((e) => !who || e.name === who);
            box.replaceChildren(...rows.slice(0, 500).map((e) => h('li', { style: 'padding:6px 0;border-bottom:1px solid var(--border-color)' },
                h('small', { style: 'display:block' }, new Date(e.t).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'medium' })), text(e))),
                ...(rows.length ? [] : [h('li', {}, 'Nessuna modifica registrata.')]));
        };
        fill('');
        const dlg = $('TU-dialog');
        dlg.replaceChildren(h('form', { method: 'dialog' },
            h('h2', {}, 'Registro modifiche'),
            h('label', {}, 'Operatore', h('select', { onchange: (e) => fill(e.target.value) },
                h('option', { value: '' }, 'Tutti'), ...names.map((n) => h('option', { value: n }, n)))),
            box,
            h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Chiudi'))));
        dlg.onclose = () => dlg.replaceChildren();
        dlg.showModal();
    }

    async function loadMenu() {
        if (!isUnlocked()) return toast('Caveau chiuso: sblocca con PIN o Passkey', false);
        if (readOnly) return;
        const mine = epoch;
        let times;
        try { times = await Store.slotTimes(); }
        catch (err) { return toast(err.message, false); }
        if (mine !== epoch) return;
        const when = (t) => t ? new Date(t).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' }) : 'non ancora presente';
        const dlg = $('TU-dialog');
        const choice = await new Promise((resolve) => {
            let result = null;
            const option = (value, label, disabled) => h('button', {
                type: 'button', class: 'btn', id: `TU-load-${value}`, disabled,
                onclick: () => { result = value; dlg.close(); }
            }, label);
            dlg.replaceChildren(h('form', { method: 'dialog' },
                h('h2', {}, 'Carica'),
                h('p', {}, 'Il piano torna com’era nella copia scelta. Le modifiche non salvate si perdono.'),
                option('salvato', `💾 Ultimo salvato · ${when(times.salvato)}`, !times.salvato),
                option('caricato', `📂 Ultimo caricato · ${when(times.caricato)}`, !times.caricato),
                option('file', '📁 Da un file .turni…'),
                h('div', { class: 'actions' },
                    h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Annulla'))));
            dlg.onclose = () => { dlg.replaceChildren(); resolve(result); };
            dlg.showModal();
        });
        if (!choice || mine !== epoch) return;
        if (choice === 'file') return restore();
        try {
            const slot = await Store.openSlot(choice);
            if (mine !== epoch) return;
            await applyLoaded(slot.state, mine, slot.screen, `ultimo ${choice}`);
        } catch (err) { toast(err.message, false); }
    }

    const commit = (mutate) => {
        const before = JSON.stringify(state);
        mutate();
        if (JSON.stringify(state) === before) return;
        undo.push(before);
        if (undo.length > 60) undo.shift();
        redo = [];
        persist();
        render();
    };

    const travel = (from, to) => {
        if (!ready() || !from.length) return;
        to.push(JSON.stringify(state));
        state = JSON.parse(from.pop());
        if (!person()) activeId = state.people[0]?.id || null;
        persist();
        render();
    };

    const setShift = (pid, date, code) => commit(() => {
        const map = state.shifts[pid] || (state.shifts[pid] = {});
        if (code) map[date] = code; else delete map[date];
    });

    /* ---------- disegno ---------- */
    const cellButton = (p, date, label) => {
        const code = state.shifts[p.id]?.[date] || '';
        const s = M.BY_CODE[code];
        const apply = (toggle) => {
            if (!ready()) return;
            const cur = state.shifts[p.id]?.[date] || '';
            setShift(p.id, date, toggle && cur === brush ? '' : brush);
        };
        return h('button', {
            type: 'button',
            class: `cell${code ? ` s-${code}` : ''}`,
            'data-pid': p.id,
            'data-date': date,
            'aria-label': `${p.name}, ${date}: ${s ? s.label : 'libero'}`,
            title: s ? `${s.label} — ${s.desc}` : '',
            // mouse: clic o trascinamento; touch e tastiera: evento click
            onpointerdown: (e) => { if (e.pointerType === 'mouse' && e.button === 0) { painting = true; apply(true); } },
            onpointerenter: (e) => { if (painting && e.buttons === 1) apply(false); },
            onclick: (e) => { if (e.pointerType !== 'mouse') apply(true); }
        }, label ? h('span', { class: 'num' }, label) : null, h('span', { class: 'code' }, code));
    };

    const dayClass = (iso) => {
        const wd = M.fromISO(iso).getDay();
        return `${wd === 0 || wd === 6 ? ' weekend' : ''}${iso === M.toISO(new Date()) ? ' today' : ''}`;
    };

    const renderTeam = (list) => {
        const head = h('tr', {}, h('th', { class: 'name', scope: 'col' }, 'Operatore'),
            ...list.map((d) => h('th', { scope: 'col', class: `day${dayClass(d)}` },
                h('small', {}, WD[M.fromISO(d).getDay()]), h('span', {}, String(M.fromISO(d).getDate())))),
            h('th', { scope: 'col', class: 'tot' }, 'Ore'));
        const body = state.people.map((p) => h('tr', {},
            h('th', { class: 'name', scope: 'row' }, h('button', {
                type: 'button', title: `Apri la scheda di ${p.name}`,
                onclick: () => { activeId = p.id; view = 'person'; render(); }
            }, p.name)),
            ...list.map((d) => h('td', { class: dayClass(d).trim() }, cellButton(p, d))),
            h('td', { class: 'tot' }, String(M.statsFor(state, p.id, list).ore))));
        const foot = ['M', 'P', 'N'].map((k) => h('tr', {},
            h('th', { class: 'name', scope: 'row' }, `${M.BY_CODE[k].label} (min ${state.settings.min[k]})`),
            ...list.map((d) => {
                const c = M.coverage(state, d);
                return h('td', { class: `cov${c.assigned && c[k] < state.settings.min[k] ? ' low' : ''}` }, c.assigned ? String(c[k]) : '·');
            }),
            h('td', { class: 'tot' })));
        return h('div', { class: 'matrix' }, h('table', {},
            h('thead', {}, head), h('tbody', {}, ...body), h('tfoot', {}, ...foot)));
    };

    const renderPerson = (list) => {
        const p = person();
        const s = M.statsFor(state, p.id, list);
        const lead = (M.fromISO(list[0]).getDay() + 6) % 7;
        const note = h('textarea', {
            id: 'TU-notes', maxLength: 4000, value: state.notes[p.id] || '',
            placeholder: readOnly ? 'Note non disponibili in consultazione' : 'Scambi turno, richieste, vincoli…',
            readOnly: readOnly,
            oninput: (e) => {
                if (readOnly) return;
                const text = e.target.value;
                if (text) state.notes[p.id] = text; else delete state.notes[p.id];
                status('Modifiche in corso…');
                clearTimeout(notesTimer);
                notesTimer = setTimeout(() => { notesTimer = null; persist(); }, 500);
            },
            onblur: () => { if (readOnly) return; if (notesTimer) { clearTimeout(notesTimer); notesTimer = null; persist(); } }
        });
        return h('div', { class: 'person' },
            h('div', { class: 'person-bar no-print' },
                h('select', { id: 'TU-person', 'aria-label': 'Operatore', onchange: (e) => { activeId = e.target.value; render(); } },
                    ...state.people.map((x) => h('option', { value: x.id, selected: x.id === p.id }, x.name))),
                readOnly ? null : h('button', { type: 'button', class: 'btn tu-edit-only', onclick: () => editPerson(p) }, 'Rinomina'),
                readOnly ? null : h('button', { type: 'button', class: 'btn danger tu-edit-only', onclick: () => removePerson(p) }, 'Rimuovi')),
            h('dl', { class: 'stats' }, ...[['Ore', s.ore], ['Mattine', s.M], ['Pomeriggi', s.P], ['Notti', s.N], ['Riposi e smonti', s.riposi], ['Assenze', s.assenze]]
                .map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, String(v))))),
            h('div', { class: 'month' },
                ...['lun', 'mar', 'mer', 'gio', 'ven', 'sab', 'dom'].map((w) => h('div', { class: 'wd' }, w)),
                ...Array.from({ length: lead }, () => h('div')),
                ...list.map((d) => h('div', { class: `mday${dayClass(d)}` }, cellButton(p, d, String(M.fromISO(d).getDate()))))),
            h('label', { class: 'notes no-print' }, 'Note operative', note));
    };

    const renderIssues = (list) => {
        const box = $('TU-issues');
        const issues = state?.people.length ? M.findIssues(state, list) : [];
        box.hidden = !issues.length;
        if (!issues.length) return;
        const names = new Map(state.people.map((p) => [p.id, p.name]));
        $('TU-issues-count').textContent = `${issues.length} da controllare`;
        $('TU-issues-list').replaceChildren(...issues.slice(0, 100).map((i) => h('li', {}, h('button', {
            type: 'button', class: i.level,
            onclick: () => {
                view = 'team';
                render();
                const sel = i.pid ? `.cell[data-pid="${i.pid}"][data-date="${i.date}"]` : `.cell[data-date="${i.date}"]`;
                const target = $('TU-board').querySelector(sel);
                target?.scrollIntoView({ block: 'center', inline: 'center' });
                target?.focus({ preventScroll: true });
            }
        }, `${M.fromISO(i.date).getDate()} · ${i.pid ? `${names.get(i.pid)}: ` : ''}${i.text}`))));
    };

    function render() {
        const board = $('TU-board');
        const active = document.activeElement;
        const keep = board.contains(active) && active.dataset.date ? [active.dataset.pid, active.dataset.date] : null;
        const scroll = board.querySelector('.matrix')?.scrollLeft;
        const title = new Date(year, month, 1).toLocaleDateString('it-IT', { month: 'long', year: 'numeric' });
        const reparto = (state?.settings?.reparto || '').trim();
        const periodText = (reparto ? reparto + ' · ' : '') + title.charAt(0).toUpperCase() + title.slice(1);
        $('TU-period-label').textContent = periodText;
        $('TU-print-title').textContent = (reparto ? reparto + ' — ' : '') + `Piano turni — ${title}`;
        const repEl = $('TU-reparto-label');
        if (repEl) {
            repEl.textContent = reparto || 'Reparto non impostato';
            repEl.hidden = false;
        }
        document.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
        $('TU-undo').disabled = !undo.length;
        $('TU-redo').disabled = !redo.length;
        const list = days();
        if (!state) {
            board.replaceChildren();
            renderIssues(list);
            return;
        }
        if (!person()) activeId = state.people[0]?.id || null;
        if (!state.people.length) {
            board.replaceChildren(h('div', { class: 'empty' },
                h('h2', {}, 'Nessun operatore in elenco'),
                h('p', {}, 'Aggiungi il personale del reparto, oppure ripristina una copia .turni.'),
                readOnly ? h('p', {}, 'Nessun piano pubblicato per la consultazione.') : h('button', { type: 'button', class: 'btn primary', onclick: () => editPerson() }, 'Aggiungi il primo operatore')));
        } else {
            board.replaceChildren(view === 'team' ? renderTeam(list) : renderPerson(list));
        }
        const matrix = board.querySelector('.matrix');
        if (matrix && scroll !== undefined) matrix.scrollLeft = scroll;
        if (keep) board.querySelector(`.cell[data-pid="${keep[0]}"][data-date="${keep[1]}"]`)?.focus({ preventScroll: true });
        renderIssues(list);
    }

    const renderPalette = () => {
        const items = [...M.SHIFT_TYPES, { code: '', label: 'Cancella', key: '⌫', desc: 'Svuota il giorno' }];
        $('TU-legend').replaceChildren(...items.map((s) => h('button', {
            type: 'button', class: 'brush', title: s.desc, 'aria-pressed': String(brush === s.code),
            onclick: () => { brush = s.code; renderPalette(); }
        }, h('span', { class: `chip${s.code ? ` s-${s.code}` : ''}` }, s.code || '×'), h('span', {}, s.label), h('kbd', {}, s.key.toUpperCase()))));
    };

    /* ---------- finestre di dialogo ---------- */
    const ask = ({ title, text, fields = [], ok = 'Conferma', danger = false }) => new Promise((resolve) => {
        const dlg = $('TU-dialog');
        const inputs = {};
        const rows = fields.map((f) => {
            const input = f.options
                ? h('select', {}, ...f.options.map(([v, l]) => h('option', { value: v, selected: v === f.value }, l)))
                : h('input', {
                    type: f.type || 'text', value: f.value ?? '', required: !!f.required,
                    autocomplete: f.type === 'password' ? 'new-password' : (f.name === 'username' ? 'username' : 'off'),
                    minLength: f.minLength, min: f.min, max: f.max, maxLength: f.maxLength, accept: f.accept,
                    placeholder: f.placeholder || ''
                });
            inputs[f.name] = input;
            return h('label', {}, f.label, input);
        });
        let result = null;
        const form = h('form', { method: 'dialog' },
            h('h2', {}, title), text ? h('p', {}, text) : null, ...rows,
            h('div', { class: 'actions' },
                h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Annulla'),
                h('button', { type: 'submit', class: `btn ${danger ? 'danger' : 'primary'}` }, ok)));
        form.addEventListener('submit', () => {
            result = Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.type === 'file' ? i.files[0] : i.value]));
        });
        dlg.replaceChildren(form);
        dlg.onclose = () => { dlg.replaceChildren(); resolve(result); };
        dlg.showModal();
    });

    /* ---------- account consultazione ---------- */
    const pickViewer = (list) => new Promise((resolve) => {
        const dlg = $('TU-dialog');
        let result = null;
        const pick = (action, account) => { result = { action, account }; dlg.close(); };
        const rows = list.map((a) => h('div', { style: 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;border-bottom:1px solid var(--border-color);padding-bottom:10px' },
            h('strong', { style: 'flex:1 1 100%;overflow-wrap:anywhere' },
                a.displayName !== a.username ? `${a.displayName} (${a.username})` : a.username),
            h('button', { type: 'button', class: 'btn', onclick: () => pick('edit', a) }, '✏️ Modifica'),
            h('button', { type: 'button', class: 'btn danger', onclick: () => pick('delete', a) }, '🗑️ Elimina')));
        dlg.replaceChildren(h('form', { method: 'dialog' },
            h('h2', {}, 'Account consultazione'),
            h('p', {}, 'Vedono i turni con username e password, senza poter modificare.' + (list.length ? '' : ' Nessun account ancora.')),
            ...rows,
            h('div', { class: 'actions' },
                h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Chiudi'),
                h('button', { type: 'button', class: 'btn primary', onclick: () => pick('new', null) }, '➕ Nuovo account'))));
        dlg.onclose = () => { dlg.replaceChildren(); resolve(result); };
        dlg.showModal();
    });

    const saveViewer = async (op, message) => {
        try {
            if (saving) await saving; // un salvataggio in corso non deve ripristinare l'elenco vecchio
            Store.ensureViewSecret(state);
            await Store.publishViewAccess(state, [op]);
            await persist();
            toast(message, true);
        } catch (e) {
            toast(e.message || String(e), false);
        }
    };

    async function editPerson(p) {
        if (!ready()) return;
        const mine = epoch;
        const r = await ask({ title: p ? 'Rinomina operatore' : 'Nuovo operatore', ok: p ? 'Salva' : 'Aggiungi',
            fields: [{ name: 'name', label: 'Cognome e nome', value: p?.name, maxLength: 80 }] });
        const name = r?.name.trim();
        if (!name || mine !== epoch) return;
        if (name.length < 2) return toast('Inserisci cognome e nome', false);
        commit(() => {
            if (p) state.people.find((x) => x.id === p.id).name = name;
            else {
                const id = M.newId();
                state.people.push({ id, name });
                state.shifts[id] = {};
                activeId = id;
            }
        });
    }

    async function removePerson(p) {
        if (!ready()) return;
        const mine = epoch;
        const r = await ask({ title: `Rimuovere ${p.name}?`, text: 'Vengono eliminati turni e note. Puoi annullare finché la sessione resta aperta.', ok: 'Rimuovi', danger: true });
        if (!r || mine !== epoch) return;
        commit(() => {
            state.people = state.people.filter((x) => x.id !== p.id);
            delete state.shifts[p.id];
            delete state.notes[p.id];
            activeId = state.people[0]?.id || null;
        });
    }

    async function rotate() {
        if (!ready()) return;
        if (!state.people.length) return toast('Aggiungi prima un operatore', false);
        const mine = epoch;
        const list = days();
        const r = await ask({ title: 'Compila con una rotazione', ok: 'Compila',
            text: 'Ferie, 104, malattia e permessi già inseriti non vengono toccati.',
            fields: [
                { name: 'pid', label: 'Operatore', value: activeId, options: state.people.map((p) => [p.id, p.name]) },
                { name: 'cycle', label: 'Sequenza', value: state.settings.cycle },
                { name: 'from', label: 'A partire dal giorno', type: 'number', value: 1, min: 1, max: list.length },
                { name: 'step', label: 'Inizia dal passo n°', type: 'number', value: 1, min: 1, max: 60 },
                { name: 'mode', label: 'Giorni già compilati', value: 'keep', options: [['keep', 'Lasciali come sono'], ['over', 'Sovrascrivi']] }
            ] });
        if (!r || mine !== epoch) return;
        const codes = M.parseCycle(r.cycle);
        if (!codes) return toast('Sequenza non valida. Esempio: M P N S R', false);
        commit(() => {
            state.settings.cycle = codes.join(' ');
            const n = M.applyCycle(state, r.pid, list.slice(Number(r.from) - 1), codes, Number(r.step) - 1, r.mode === 'over');
            activeId = r.pid;
            toast(`${n} giorni compilati`, true);
        });
    }

    
    async function editReparto() {
        if (!ready()) return;
        const r = await ask({
            title: 'Nome reparto',
            text: 'Es. DSM, Medicina, Chirurgia… Comparirà in consultazione e in stampa.',
            fields: [{ name: 'reparto', label: 'Reparto', value: state.settings.reparto || '', maxLength: 80 }]
        });
        if (!r) return;
        commit(() => { state.settings.reparto = String(r.reparto || '').trim().slice(0, 80); });
        toast(state.settings.reparto ? `Reparto: ${state.settings.reparto}` : 'Nome reparto rimosso', true);
    }

async function minimums() {
        if (!ready()) return;
        const mine = epoch;
        const r = await ask({ title: 'Copertura minima per turno', ok: 'Salva',
            fields: ['M', 'P', 'N'].map((k) => ({ name: k, label: M.BY_CODE[k].label, type: 'number', min: 0, max: 99, value: state.settings.min[k] })) });
        if (!r || mine !== epoch) return;
        commit(() => { for (const k of ['M', 'P', 'N']) state.settings.min[k] = Math.max(0, Math.min(99, Math.trunc(Number(r[k])) || 0)); });
    }

    const stamp = () => `${year}-${String(month + 1).padStart(2, '0')}`;

    /** Le esportazioni in chiaro chiedono di nuovo il PIN: non basta trovare il caveau aperto. */
    const askPinToExport = async (title, text) => {
        const res = await ask({ title, text, ok: 'Esporta', danger: true, fields: [{ name: 'pin', label: 'Riscrivi il PIN della caposala', type: 'password', required: true, maxLength: 32 }] });
        if (!res) return false;
        try {
            const check = await Store.verifyPin(res.pin);
            if (check.valid) return true;
            toast(check.wiped ? 'Tentativi esauriti: caveau cancellato' : `PIN errato: niente esportazione. Rimasti ${check.attemptsLeft} tentativi.`, false);
            if (check.wiped) location.reload();
        } catch (e) {
            toast(e.message || String(e), false);
        }
        return false;
    };

    async function exportCsv() {
        if (!ready()) return;
        const mine = epoch;
        const ok = await askPinToExport('Esportare il mese in CSV?', 'Il file è in chiaro e contiene nomi, malattie e permessi 104. Conservalo solo dove autorizzato.');
        if (ok && mine === epoch) download(`turni_${stamp()}.csv`, M.toCsv(state, days()), 'text/csv;charset=utf-8');
    }

    async function exportSql() {
        if (!ready()) return;
        const mine = epoch;
        const ok = await askPinToExport('Esportare per il database?', 'Script SQLite con tutti i mesi, in chiaro, dati sanitari compresi. Importalo sul server autorizzato e poi eliminalo.');
        if (ok && mine === epoch) download(`turni_${stamp()}.sql`, M.toSql(state), 'application/sql');
    }

    async function backup() {
        if (!ready()) return;
        const mine = epoch;
        const r = await ask({ title: 'Copia cifrata', ok: 'Scarica',
            text: 'La passphrase è separata dal PIN e non è recuperabile. Comunicala su un canale diverso dal file.',
            fields: [
                { name: 'a', label: `Passphrase (almeno ${Store.MIN_PASSPHRASE} caratteri)`, type: 'password', minLength: Store.MIN_PASSPHRASE },
                { name: 'b', label: 'Ripeti la passphrase', type: 'password', minLength: Store.MIN_PASSPHRASE }
            ] });
        if (!r || mine !== epoch) return;
        if (r.a !== r.b) return toast('Le due passphrase non coincidono', false);
        try {
            const text = await Store.exportBackup(state, r.a);
            if (mine !== epoch) return;
            download(`turni_${stamp()}.turni`, text, 'application/json');
            toast('Copia cifrata scaricata', true);
            $('TU-backup-due').hidden = true;
            await Store.markBackup();
        } catch (err) { toast(err.message, false); }
    }

    /**
 * Archivia mese: automatico nel caveau (PIN/Passkey).
 * Opzionale: anche file .turni di trasporto con passphrase (fuori dispositivo).
 */
    async function archiveMonth() {
        if (!ready()) return;
        const mine = epoch;
        const label = new Date(year, month, 1).toLocaleDateString('it-IT', { month: 'long', year: 'numeric' });
        const rep = (state.settings.reparto || '').trim();
        try {
            const snap = M.monthSnapshot(state, year, month);
            await Store.sealMonthArchive(stamp(), snap);
            if (mine !== epoch) return;
            lastAutoArchiveStamp = stamp();
            toast(`Mese ${label} cifrato e salvato nel caveau`, true);

            const r = await ask({
                title: 'Copia di trasporto?',
                ok: 'Scarica anche .turni',
                cancel: 'Solo caveau',
                text: 'Il mese è già al sicuro nel caveau (solo caposala con PIN/Passkey). Vuoi anche un file .turni con passphrase separata da portare fuori (RES_DATAS, backup offline)?',
                fields: [
                    { name: 'a', label: `Passphrase (almeno ${Store.MIN_PASSPHRASE} caratteri)`, type: 'password', minLength: Store.MIN_PASSPHRASE },
                    { name: 'b', label: 'Ripeti la passphrase', type: 'password', minLength: Store.MIN_PASSPHRASE }
                ]
            });
            if (!r || mine !== epoch) return;
            if (r.a !== r.b) return toast('Le due passphrase non coincidono', false);
            const text = await Store.exportBackup(snap, r.a);
            if (mine !== epoch) return;
            const slug = (rep || 'reparto').replace(/[^\w\-àèéìòù]+/gi, '_').slice(0, 40);
            download(`turni_${stamp()}_${slug}.turni`, text, 'application/json');
            toast('Risorsa .turni scaricata', true);
        } catch (err) { toast(err.message, false); }
    }

    /** Riprende un mese archiviato nel caveau (merge turni + note di quel mese). */
    async function resumeMonth() {
        if (!ready()) return;
        const mine = epoch;
        let list;
        try { list = await Store.listMonthArchives(); }
        catch (err) { return toast(err.message, false); }
        if (!list.length) return toast('Nessun mese archiviato nel caveau', false);

        const choice = await ask({
            title: 'Riprendi mese dal caveau',
            ok: 'Riprendi',
            text: 'Sostituisce i turni e le note del mese scelto con quelli archiviati (cifratura PIN/Passkey). Gli altri mesi restano invariati.',
            fields: [{
                name: 'stamp',
                label: 'Mese archiviato',
                value: list[0].stamp,
                options: list.map((a) => {
                    const [y, m] = String(a.stamp).split('-').map(Number);
                    const lab = new Date(y, m - 1, 1).toLocaleDateString('it-IT', { month: 'long', year: 'numeric' });
                    const when = a.savedAt ? new Date(a.savedAt).toLocaleString('it-IT') : '';
                    return [a.stamp, `${lab}${a.reparto ? ' · ' + a.reparto : ''} · ${a.people} op. · ${when}`];
                })
            }]
        });
        if (!choice?.stamp || mine !== epoch) return;
        try {
            const archived = await Store.openMonthArchive(choice.stamp);
            if (mine !== epoch) return;
            const [y, m] = String(choice.stamp).split('-').map(Number);
            const monthSet = new Set(M.monthDays(y, m - 1));
            commit(() => {
                const byId = new Map(state.people.map((p) => [p.id, p]));
                for (const p of archived.people) {
                    if (!byId.has(p.id)) {
                        state.people.push({ id: p.id, name: p.name });
                        byId.set(p.id, p);
                        state.shifts[p.id] = {};
                    }
                    const dest = state.shifts[p.id] || (state.shifts[p.id] = {});
                    for (const d of monthSet) delete dest[d];
                    for (const [d, code] of Object.entries(archived.shifts[p.id] || {})) {
                        if (monthSet.has(d)) dest[d] = code;
                    }
                    if (archived.notes[p.id]) state.notes[p.id] = archived.notes[p.id];
                    else if (monthSet.size) {
                        /* note sono per operatore, non per mese: non cancelliamo note vive */
                    }
                }
                if (archived.settings?.reparto && !state.settings.reparto) {
                    state.settings.reparto = archived.settings.reparto;
                }
            });
            year = y;
            month = m - 1;
            render();
            toast(`Mese ${choice.stamp} ripreso dal caveau`, true);
        } catch (err) { toast(err.message, false); }
    }

    async function restore() {
        // Ammesso anche con dati illeggibili (state nullo): è la via di recupero.
        if (!isUnlocked()) return toast('Caveau chiuso: sblocca con PIN o Passkey', false);
        const mine = epoch;
        const r = await ask({ title: 'Ripristina una copia .turni', ok: 'Ripristina', danger: true,
            text: 'Il piano presente su questo dispositivo viene sostituito.',
            fields: [
                { name: 'file', label: 'File', type: 'file', accept: '.turni,application/json' },
                { name: 'pass', label: 'Passphrase', type: 'password' }
            ] });
        if (!r?.file || mine !== epoch) return;
        if (r.file.size > 6 * 1024 * 1024) return toast('File troppo grande', false);
        try {
            const next = await Store.importBackup(await r.file.text(), r.pass);
            if (mine !== epoch) return;
            await applyLoaded(next, mine);
        } catch (err) { toast(err.message, false); }
    }

    /* ---------- apertura / blocco ---------- */
    const hideBroken = () => { $('TU-broken').hidden = true; };

    /** Avviso alla caposala se la copia .turni manca da 7 giorni (o non c'è mai stata). */
    async function checkBackupDue() {
        const mine = epoch;
        let at;
        try { at = await Store.lastBackupAt(); } catch (_) { return; }
        if (mine !== epoch || !state?.people.length) return;
        const days = Math.floor((Date.now() - at) / 86400000);
        if (at && days < 7) { $('TU-backup-due').hidden = true; return; }
        $('TU-backup-due-text').textContent = at
            ? `Non scarichi una copia .turni da ${days} giorni.`
            : 'Non hai ancora scaricato una copia .turni: se perdi questo dispositivo, perdi i turni.';
        $('TU-backup-due').hidden = false;
    }
    $('TU-btn-backup-now').addEventListener('click', () => backup());
    $('TU-btn-backup-later').addEventListener('click', () => { $('TU-backup-due').hidden = true; });

    /* ---------- Smart Upload verso la sede ---------- */
    let uploadWaiting = false;
    let nextAuto = 0;
    let lastDrift = 0;
    let tending = false;
    const shortDate = (t) => new Date(t).toLocaleDateString('it-IT');

    /** Controlla l'orologio e, se sono passati 30 giorni, invia alla sede. */
    async function tend() {
        if (tending || readOnly || !state || !isUnlocked()) return;
        tending = true;
        const mine = epoch;
        try {
            const clock = await Store.checkClock();
            if (mine !== epoch) return;
            $('TU-clock').hidden = !clock.drift;
            if (clock.drift) {
                const minutes = Math.round(Math.abs(clock.drift) / 60000);
                const amount = minutes < 120 ? `${minutes} minuti` : minutes < 2880 ? `${Math.round(minutes / 60)} ore` : `${Math.round(minutes / 1440)} giorni`;
                const text = `Orologio del dispositivo ${clock.drift > 0 ? 'avanti' : 'indietro'} di ${amount}`;
                $('TU-clock-text').textContent = `⏰ ${text}. Riattiva data e ora automatiche.`;
                if (Math.sign(clock.drift) !== Math.sign(lastDrift)) await Store.appendLog([{ kind: 'avviso', name: `⏰ ${text}` }]);
            }
            lastDrift = clock.drift;

            let at = await Store.autoSendAt();
            if (!at || at > clock.now) { at = clock.now; await Store.setAutoSendAt(at); }
            if (clock.now - at >= Store.AUTO_SEND_MS && state.people.length) {
                const today = new Date(clock.now);
                let res = null;
                // solo il mese finito: quello in corso è ancora una bozza e la conferma lo chiuderebbe
                const d = new Date(today.getFullYear(), today.getMonth() - 1, 1);
                const mese = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
                if (mine === epoch && state.people.some((p) => Object.keys(state.shifts[p.id] || {}).some((day) => day.startsWith(mese)))) {
                    const queued = await Store.queueUpload(state, mese); // se la sede lo ha già, non parte
                    if (queued.outcome === 'in-coda') {
                        res = queued;
                        await Store.appendLog([{ kind: 'avviso', name: `📤 Invio automatico alla sede: ${mese}` }]);
                    }
                }
                at = clock.now;
                await Store.setAutoSendAt(at);
                if (res && mine === epoch) { nextAuto = at + Store.AUTO_SEND_MS; showUpload(res); toast('Invio automatico alla sede avviato', true); }
            }
            nextAuto = at + Store.AUTO_SEND_MS;
        } catch (_) { /* caveau chiuso o worker non pronto: si riprova */ }
        finally { tending = false; }
    }

    function showUpload(res) {
        uploadWaiting = !!res?.pending.length;
        $('TU-upload-status').textContent = uploadWaiting
            ? `· 📤 Sede: in attesa (${res.pending.join(', ')}), invio al server momentaneamente non disponibile, riprovo da solo`
            : res?.lastAt ? `· 📤 Sede: inviato il ${new Date(res.lastAt).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' })}` : '';
        if (nextAuto) $('TU-upload-status').textContent += ` · prossimo automatico: ${shortDate(nextAuto)}`;
    }
    async function retryUploads() {
        if (readOnly || !state || !isUnlocked()) return;
        const mine = epoch;
        try { await tend(); const res = await Store.flushUploads(); if (mine === epoch) showUpload(res); }
        catch (_) { /* caveau chiuso o worker non pronto: la coda resta */ }
    }
    const monthName = (mese) => new Date(`${mese}-01T12:00:00`).toLocaleDateString('it-IT', { month: 'long', year: 'numeric' });
    const count = (p) => p.operatori.reduce((n, o) => n + Object.keys(o.turni).length, 0);

    /** Il contenuto dell'invio: tabella leggibile e, sotto, il testo esatto (JSON). */
    function payloadView(payload) {
        const cell = 'border:1px solid var(--border-color);padding:4px 6px;text-align:left;vertical-align:top';
        return h('div', {},
            h('p', {}, `Reparto: ${payload.reparto} · Mese: ${monthName(payload.mese)} · Operatori: ${payload.operatori.length} · Turni: ${count(payload)}`),
            h('div', { style: 'max-height:30vh;overflow:auto' }, h('table', { style: 'border-collapse:collapse;width:100%' },
                h('tr', {}, h('th', { style: cell }, 'Nome'), h('th', { style: cell }, 'Giorno e codice')),
                ...payload.operatori.map((o) => h('tr', {}, h('td', { style: cell }, o.nome),
                    h('td', { style: cell }, Object.entries(o.turni).map(([d, c]) => `${d.slice(8)}: ${c}`).join(' · ') || 'nessun turno'))))),
            h('details', {}, h('summary', {}, 'Testo esatto inviato al server'),
                h('pre', { style: 'max-height:30vh;overflow:auto;font-size:12px' }, JSON.stringify(payload, null, 2))));
    }

    /** Finestra con contenuto libero; risolve true solo se si preme il pulsante di conferma. */
    function sheet(title, body, okLabel) {
        const dlg = $('TU-dialog');
        return new Promise((resolve) => {
            let ok = false;
            dlg.replaceChildren(h('form', { method: 'dialog' }, h('h2', {}, title), ...body,
                h('div', { class: 'actions' },
                    h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, okLabel ? 'Annulla' : 'Chiudi'),
                    ...(okLabel ? [h('button', { type: 'button', class: 'btn primary', id: 'TU-sheet-ok', onclick: () => { ok = true; dlg.close(); } }, okLabel)] : []))));
            dlg.onclose = () => { dlg.replaceChildren(); resolve(ok); };
            dlg.showModal();
        });
    }

    function receiptView(entry) {
        const r = entry.receipt || {};
        const lines = [
            `✅ Il server ha ricevuto i turni di ${monthName(entry.mese)}.`,
            r.numero ? `Ricevuta n. ${r.numero}` : 'Il server ha confermato senza numero di ricevuta.',
            r.ora ? `Ora del server: ${r.ora}` : `Inviato il ${new Date(entry.at).toLocaleString('it-IT')}`,
            r.operatori ? `Il server ha contato: ${r.operatori} operatori, ${r.turni} turni.` : '',
            r.verificata ? '🔒 Contenuto ricevuto identico a quello inviato.' : 'Il server non permette di confrontare il contenuto.'
        ].filter(Boolean);
        let payload = null;
        try { payload = JSON.parse(entry.contenuto); } catch (_) {}
        return h('div', { class: 'TU-receipt' }, ...lines.map((t) => h('p', {}, t)), ...(payload ? [payloadView(payload)] : []),
            ...(entry.cancellato ? [h('p', {}, '🗑️ Contenuto cancellato dopo 30 giorni: resta solo la ricevuta.')] : []));
    }

    async function showSent() {
        if (!ready()) return;
        const mine = epoch;
        try {
            const res = await Store.flushUploads(true);
            if (mine !== epoch) return;
            showUpload(res);
            const waiting = res.pending.length
                ? [h('p', {}, `⏳ Non ancora ricevuti dal server: ${res.pending.map(monthName).join(', ')}.`)] : [];
            await sheet('Invii alla sede', [...waiting,
                ...(res.sent.length ? res.sent.map(receiptView) : [h('p', {}, 'Il server non ha ancora ricevuto niente.')])]);
        } catch (err) { toast(err.message, false); }
    }

    async function publish() {
        if (!ready()) return;
        const mine = epoch;
        const mese = stamp();
        let prima;
        try { prima = (await Store.sentUploads()).sent.find((e) => e.mese === mese); }
        catch (err) { return toast(err.message, false); }
        if (mine !== epoch) return;
        // mese già confermato dalla sede e turni diversi: serve una rettifica voluta
        const rettifica = !!prima && prima.contenuto !== JSON.stringify(Store.uploadPayload(state, mese));
        const ok = await sheet(rettifica ? 'Rettifica alla sede' : 'Invia alla sede', [
            ...(rettifica ? [h('p', {}, `⚠️ La sede ha già ricevuto ${monthName(mese)}. Invia una rettifica solo se qualcosa è cambiato davvero (per esempio una malattia).`)] : []),
            h('p', {}, `Stai per inviare al server i turni di ${monthName(mese)}.`),
            h('p', {}, '✅ PARTONO: nome del reparto, nomi degli operatori, giorno e codice di ogni turno (anche MAL, 104, PERM e ferie).'),
            h('p', {}, '🚫 NON PARTONO: note, password, PIN, altri mesi, registro modifiche.'),
            payloadView(Store.uploadPayload(state, mese))
        ], rettifica ? 'Invia rettifica' : 'Invia adesso');
        if (!ok || mine !== epoch) return;
        $('TU-upload-status').textContent = '· 📤 Invio in corso…';
        try {
            const queued = await Store.queueUpload(state, mese, rettifica);
            const res = await Store.flushUploads(true);
            if (mine !== epoch) return;
            showUpload(res);
            const entry = res.sent.find((e) => e.mese === mese);
            if (res.pending.includes(mese)) {
                await sheet('Invio non riuscito', [h('p', {}, '⚠️ Invio al server momentaneamente non disponibile.'), h('p', {}, 'I turni non sono stati ricevuti: restano in coda, cifrati, e partono da soli quando il server risponde.')]);
            } else if (entry) {
                await sheet('Ricevuta della sede', [
                    ...(queued.outcome === 'invariato' ? [h('p', {}, 'Niente di cambiato: la sede ha già questa versione.')] : []),
                    h('p', {}, `✅ OK: la sede ha ricevuto ${monthName(mese)}. Il mese è chiuso, il prossimo invio è quello del mese successivo.`),
                    receiptView(entry)]);
            }
        } catch (err) { showUpload(null); toast(err.message, false); }
    }
    window.addEventListener('online', retryUploads);
    setInterval(() => { if (uploadWaiting) retryUploads(); else tend(); }, 60000);

    /* Ospite: uscita automatica dopo 10 minuti senza toccare nulla. */
    const GUEST_IDLE_MS = 10 * 60 * 1000;
    let lastTouch = Date.now();
    let lastTouchMono = performance.now();
    const checkGuestIdle = () => {
        if (readOnly && Math.max(Date.now() - lastTouch, performance.now() - lastTouchMono) >= GUEST_IDLE_MS) {
            api.clearViewSession();
            toast('Uscita automatica dopo 10 minuti di inattività', true);
        }
    };
    for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll']) {
        // prima il controllo: al risveglio del telefono un tocco non deve riaprire una sessione scaduta
        document.addEventListener(type, () => { checkGuestIdle(); lastTouch = Date.now(); lastTouchMono = performance.now(); }, { capture: true, passive: true });
    }
    setInterval(checkGuestIdle, 10000);
    document.addEventListener('visibilitychange', checkGuestIdle);

    async function load() {
        if (loading || state) return;
        loading = true;
        const mine = epoch;
        status('Apertura del piano…');
        try {
            const res = await Store.loadRoster();
            if (mine !== epoch) return;
            state = res.state || M.emptyState();
            rev = res.rev;
            logged = structuredClone(state);
            loadNote = '';
            checkBackupDue();
            retryUploads();
            // Riallinea la copia di consultazione alle regole di privacy correnti
            if (state.viewSecret) {
                Store.publishViewAccess(state, null)
                    .catch((e) => log(`🩺 [ TURNISTICA ] Pubblicazione consultazione: ${e.message}`, 'warn'));
            }
            undo = [];
            redo = [];
            hideBroken();
            status(res.migrated ? 'Dati precedenti cifrati ora' : 'Archivio cifrato aperto', 'ok');
            render();
        } catch (err) {
            if (mine !== epoch) return;
            // Mai sovrascrivere un archivio che non si riesce ad aprire.
            state = null;
            status(err.message, 'err');
            $('TU-broken-text').textContent = `${err.message}. I dati salvati non sono stati toccati.`;
            $('TU-broken').hidden = false;
            log(`🩺 [ TURNISTICA ] Apertura fallita (${err.code || err.name})`, 'warn');
            render();
        } finally {
            loading = false;
            if (mine !== epoch && isUnlocked()) load();
        }
    }

    const wipe = () => {
        epoch++;
        state = null;
        $('TU-backup-due').hidden = true;
        nextAuto = 0;
        lastDrift = 0;
        $('TU-clock').hidden = true;
        uploadWaiting = false;
        $('TU-upload-status').textContent = '';
        rev = 0;
        logged = null;
        loadNote = '';
        undo = [];
        redo = [];
        activeId = null;
        pending = false;
        painting = false;
        clearTimeout(notesTimer);
        notesTimer = null;
        const dlg = $('TU-dialog');
        if (dlg.open) dlg.close();
        dlg.replaceChildren();
        $('TU-board').replaceChildren();
        $('TU-issues-list').replaceChildren();
        $('TU-issues').hidden = true;
        hideBroken();
        status('Caveau chiuso');
    };

    /* ---------- eventi ---------- */
    const shiftMonth = (n) => {
        const d = new Date(year, month + n, 1);
        year = d.getFullYear();
        month = d.getMonth();
        render();
    };
    $('TU-prev').addEventListener('click', () => shiftMonth(-1));
    $('TU-next').addEventListener('click', () => shiftMonth(1));
    $('TU-today').addEventListener('click', () => { year = new Date().getFullYear(); month = new Date().getMonth(); render(); });
    document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => { view = b.dataset.view; render(); }));
    $('TU-undo').addEventListener('click', () => travel(undo, redo));
    $('TU-redo').addEventListener('click', () => travel(redo, undo));
    /** Stampa una sola scheda A4 orizzontale: tutti gli operatori × tutti i giorni del mese. */
    const printMonth = () => {
        if (!state) return;
        // Forza sempre la griglia di reparto (non la scheda persona)
        const prevView = view;
        view = 'team';
        const n = state.people.length;
        document.body.classList.toggle('print-dense', n >= 12);
        document.body.classList.toggle('print-very-dense', n >= 20);
        render();
        // Lascia al browser un frame per ridisegnare la matrice prima del dialogo di stampa
        requestAnimationFrame(() => {
            window.print();
            // afterprint ripristina; se non scatta (alcuni browser), ripristina comunque
            setTimeout(() => {
                document.body.classList.remove('print-dense', 'print-very-dense');
                if (view === 'team' && prevView === 'person') { view = prevView; render(); }
            }, 800);
        });
    };

    const actions = { 'TU-btn-add-person': () => editPerson(), 'TU-btn-rotate': rotate, 'TU-btn-reparto': editReparto, 'TU-btn-min': minimums,
        'TU-btn-print': printMonth, 'TU-btn-backup': backup, 'TU-btn-archive-month': archiveMonth,
        'TU-btn-resume-month': resumeMonth, 'TU-btn-save': saveNow, 'TU-btn-load': loadMenu, 'TU-btn-upload': publish, 'TU-btn-sent': showSent, 'TU-btn-log': showLog,
        'TU-btn-restore': restore, 'TU-btn-export': exportCsv, 'TU-btn-sql': exportSql,
        'TU-btn-restore-broken': restore };
    for (const [id, fn] of Object.entries(actions)) {
        const el = $(id);
        if (!el) continue;
        el.addEventListener('click', () => { el.closest('details')?.removeAttribute('open'); fn(); });
    }
    window.addEventListener('pointerup', () => { painting = false; });
    document.addEventListener('click', (e) => {
        document.querySelectorAll('details.menu[open]').forEach((d) => { if (!d.contains(e.target)) d.open = false; });
    });

    // Stampa: di default le assenze diventano "A" (nessun dato sanitario in bacheca).
    // Densità automatica in base al numero di operatori (un solo foglio A4 landscape).
    window.addEventListener('beforeprint', () => {
        if (!state) return;
        const n = state.people.length;
        document.body.classList.toggle('print-dense', n >= 12);
        document.body.classList.toggle('print-very-dense', n >= 20);
        if (view !== 'team') {
            view = 'team';
            render();
        }
        if ($('TU-print-full').checked) return;
        document.querySelectorAll('#TU-board .cell').forEach((c) => {
            const code = c.querySelector('.code');
            if (code && M.BY_CODE[code.textContent]?.absence) {
                code.dataset.real = code.textContent;
                code.textContent = 'A';
                c.className = 'cell masked';
            }
        });
    });
    window.addEventListener('afterprint', () => {
        document.body.classList.remove('print-dense', 'print-very-dense');
        render();
    });

    document.addEventListener('keydown', (e) => {
        const t = e.target;
        if (!state || $('TU-dialog').open || t.closest('input, textarea, select')) return;
        const key = e.key.toLowerCase();
        if (e.ctrlKey || e.metaKey) {
            if (key === 's') { e.preventDefault(); saveNow(); return; }
            if (key === 'z' || key === 'y') { e.preventDefault(); if (key === 'y' || e.shiftKey) travel(redo, undo); else travel(undo, redo); }
            return;
        }
        if (e.altKey || !t.classList?.contains('cell')) return;
        const { pid, date } = t.dataset;
        const focus = (p, d) => $('TU-board').querySelector(`.cell[data-pid="${p}"][data-date="${d}"]`)?.focus();
        const step = view === 'team' ? { arrowleft: -1, arrowright: 1 }[key] : { arrowleft: -1, arrowright: 1, arrowup: -7, arrowdown: 7 }[key];
        if (step) { e.preventDefault(); focus(pid, M.addDays(date, step)); return; }
        if (view === 'team' && (key === 'arrowup' || key === 'arrowdown')) {
            e.preventDefault();
            const i = state.people.findIndex((p) => p.id === pid) + (key === 'arrowup' ? -1 : 1);
            if (state.people[i]) focus(state.people[i].id, date);
            return;
        }
        const type = M.SHIFT_TYPES.find((s) => s.key === key);
        const clear = key === 'delete' || key === 'backspace';
        if ((!type && !clear) || !ready()) return;
        e.preventDefault();
        setShift(pid, date, clear ? '' : type.code);
        if (type) focus(pid, M.addDays(date, 1));
    });

    renderPalette();
    render();

    const setOverlay = (locked) => {
        const o = $('TU-locked-overlay');
        o.classList.toggle('visible', locked);
        o.setAttribute('aria-hidden', String(!locked));
    };

    const setChromeReadOnly = (ro) => {
        document.body.classList.toggle('tu-readonly', !!ro);
        document.querySelectorAll('.tu-edit-only').forEach((el) => { el.hidden = !!ro; });
        $('TU-btn-exit-view').hidden = !ro;
        document.body.classList.toggle('tu-readonly', !!ro);
    };

    $('TU-btn-exit-view').addEventListener('click', () => api.clearViewSession());

    const api = {
        async reload() { state = null; await load(); },
        setUnlocked(unlocked) {
            if (unlocked) {
                readOnly = false;
                viewUser = null;
                setChromeReadOnly(false);
                setOverlay(false);
                load();
            } else if (!viewUser) {
                readOnly = false;
                setChromeReadOnly(false);
                setOverlay(true);
                wipe();
            }
        },
        /** Sessione consultazione (caveau chiuso, sola lettura). */
        setViewSession(session) {
            lastTouch = Date.now();
            lastTouchMono = performance.now();
            if (!session?.state) return;
            readOnly = true;
            viewUser = {
                username: session.username,
                displayName: session.displayName,
                publishedAt: session.publishedAt
            };
            state = session.state;
            rev = 0;
            undo = [];
            redo = [];
            setChromeReadOnly(true);
            setOverlay(false);
            status(`Consultazione: ${viewUser.displayName} · aggiornato ${new Date(viewUser.publishedAt || Date.now()).toLocaleString('it-IT')}`, 'ok');
            render();
        },
        clearViewSession() {
            if (!readOnly) return;
            viewUser = null;
            readOnly = false;
            setChromeReadOnly(false);
            wipe();
            setOverlay(true);
            status('');
            render();
        },
        isReadOnly: () => readOnly,
        viewUser: () => viewUser,
        async save() { return state && !readOnly ? persist() : false; },
        isDirty: () => !readOnly && (pending || !!notesTimer),
        async manageViewers() {
            if (!ready()) return;
            const mine = epoch;
            const list = await Store.listViewAccounts();
            const choice = await pickViewer(list);
            if (!choice || mine !== epoch) return;
            const acc = choice.account;

            if (choice.action === 'delete') {
                const yes = await ask({
                    title: `Eliminare «${acc.username}»?`,
                    text: 'Questa persona non potrà più entrare con questo account. Turni e operatori non cambiano.',
                    ok: 'Elimina', danger: true
                });
                if (yes && mine === epoch) await saveViewer({ username: acc.username, remove: true }, 'Account «' + acc.username + '» eliminato');
            } else {
                const min = Store.MIN_VIEW_PASSWORD;
                const r = await ask({
                    title: acc ? `Modifica «${acc.username}»` : 'Nuovo account consultazione',
                    text: acc ? 'Lascia vuote le password per non cambiarle.' : '',
                    fields: [
                        ...(acc ? [] : [{ name: 'username', label: 'Username', value: '', required: true, maxLength: 40 }]),
                        { name: 'displayName', label: 'Nome visualizzato (opzionale)', value: acc?.displayName || '', maxLength: 60 },
                        { name: 'password', label: (acc ? 'Nuova password' : 'Password') + ' (min. ' + min + ' caratteri)', type: 'password', value: '', required: !acc, minLength: min },
                        { name: 'password2', label: 'Ripeti la password', type: 'password', value: '', required: !acc, minLength: min }
                    ],
                    ok: 'Salva account'
                });
                if (!r || mine !== epoch) return;

                const uname = acc ? acc.username : String(r.username || '').trim().toLowerCase();
                if (uname.length < 2) return toast('Username non valido (almeno 2 caratteri)', false);
                if (!acc && list.some((a) => a.username === uname)) return toast('«' + uname + '» esiste già: usa Modifica', false);
                const p1 = String(r.password || '');
                if ((!acc || p1) && p1.length < min) return toast('Password troppo corta (min. ' + min + ' caratteri)', false);
                if (p1 !== String(r.password2 || '')) return toast('Le due password non coincidono', false);
                const displayName = String(r.displayName || '').trim().slice(0, 60) || uname;
                await saveViewer({ username: uname, displayName, password: p1 }, 'Account «' + uname + '» salvato');
            }
            if (mine === epoch) await this.manageViewers();
        }
    };
    return api;
}
