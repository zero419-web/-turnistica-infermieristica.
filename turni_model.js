/**
 * Turnistica — modello dati e regole (nessun DOM, nessuna cifratura).
 * Le date sono stringhe ISO locali YYYY-MM-DD.
 */

export const SHIFT_TYPES = Object.freeze([
    { code: 'M',    label: 'Mattina',    hours: 7,  key: 'm', work: true,  desc: '06:00–13:00 / 07:00–14:00' },
    { code: 'P',    label: 'Pomeriggio', hours: 7,  key: 'p', work: true,  desc: '13:00–20:00 / 14:00–21:00' },
    { code: 'N',    label: 'Notte',      hours: 10, key: 'n', work: true,  desc: '20:00–06:00 / 21:00–07:00' },
    { code: 'S',    label: 'Smonto',     hours: 0,  key: 's', desc: 'Riposo post-notte' },
    { code: 'R',    label: 'Riposo',     hours: 0,  key: 'r', desc: 'Riposo programmato' },
    { code: 'F',    label: 'Ferie',      hours: 0,  key: 'f', absence: true, desc: 'Ferie' },
    { code: '104',  label: '104',        hours: 0,  key: '1', absence: true, desc: 'Permesso L.104 / assistenza' },
    { code: 'MAL',  label: 'Malattia',   hours: 0,  key: 'k', absence: true, desc: 'Malattia' },
    { code: 'PERM', label: 'Permesso',   hours: 0,  key: 'e', absence: true, desc: 'Permesso / altro' }
]);
/** Solo per la consultazione: assenza senza motivo. Non compare nella tavolozza. */
const HIDDEN_ABSENCE = Object.freeze({ code: 'A', label: 'Assente', hours: 0, absence: true, desc: 'Assente' });
export const BY_CODE = Object.freeze(Object.fromEntries([...SHIFT_TYPES, HIDDEN_ABSENCE].map((s) => [s.code, s])));
/** Codici che rivelano salute o permessi: in consultazione diventano «A». */
export const PRIVATE_CODES = Object.freeze(['104', 'MAL', 'PERM']);
export const DEFAULT_CYCLE = 'M P N S R';

const pad = (n) => String(n).padStart(2, '0');
export const toISO = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const fromISO = (s) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    if (!m) return null;
    const d = new Date(+m[1], +m[2] - 1, +m[3]);
    return toISO(d) === s ? d : null;
};
export const addDays = (iso, n) => {
    const d = fromISO(iso);
    d.setDate(d.getDate() + n);
    return toISO(d);
};
export const monthDays = (year, month) =>
    Array.from({ length: new Date(year, month + 1, 0).getDate() }, (_, i) => toISO(new Date(year, month, i + 1)));

export const newId = () => `p_${crypto.getRandomValues(new Uint32Array(2)).join('')}`;

export const emptyState = () => ({
    version: 2,
    people: [],
    shifts: {},
    notes: {},
    settings: { min: { M: 2, P: 2, N: 1 }, cycle: DEFAULT_CYCLE, reparto: '' },
    updatedAt: 0
});

/** Accetta il formato v1 (IndexedDB in chiaro) e v2; scarta tutto ciò che non è valido. */
export function normalizeState(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.people)) throw new Error('Formato dati non riconosciuto');
    const out = emptyState();
    const seen = new Set();
    for (const p of raw.people) {
        const id = String(p?.id || '');
        const name = String(p?.name || '').trim().slice(0, 80);
        if (!/^p_[\w-]{1,60}$/.test(id) || !name || seen.has(id)) continue;
        seen.add(id);
        out.people.push({ id, name });
        const days = {};
        for (const [date, code] of Object.entries(raw.shifts?.[id] || {})) {
            if (fromISO(date) && Object.hasOwn(BY_CODE, code)) days[date] = code;
        }
        out.shifts[id] = days;
        const note = String(raw.notes?.[id] || '').slice(0, 4000);
        if (note) out.notes[id] = note;
    }
    for (const c of ['M', 'P', 'N']) {
        const v = Number(raw.settings?.min?.[c]);
        if (Number.isInteger(v) && v >= 0 && v <= 99) out.settings.min[c] = v;
    }
    if (parseCycle(raw.settings?.cycle)) out.settings.cycle = String(raw.settings.cycle);
    const rep = String(raw.settings?.reparto || '').trim().slice(0, 80);
    if (rep) out.settings.reparto = rep;
    out.updatedAt = Number(raw.updatedAt) || 0;
    // Segreto pubblicazione consultazione (solo caveau; non va in snapshot view)
    if (typeof raw.viewSecret === 'string' && raw.viewSecret.length >= 40 && raw.viewSecret.length <= 200) {
        out.viewSecret = raw.viewSecret;
    }
    return out;
}

/** Differenze tra due piani, per il registro delle modifiche. Il testo delle note non viene copiato. */
export function diffStates(before, after) {
    const out = [];
    const old = new Map(before.people.map((p) => [p.id, p.name]));
    const ids = new Set(after.people.map((p) => p.id));
    for (const p of before.people) if (!ids.has(p.id)) out.push({ kind: 'rimosso', name: p.name });
    for (const { id, name } of after.people) {
        if (!old.has(id)) out.push({ kind: 'aggiunto', name });
        else if (old.get(id) !== name) out.push({ kind: 'rinominato', name, from: old.get(id) });
        const a = before.shifts[id] || {};
        const b = after.shifts[id] || {};
        for (const date of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
            if ((a[date] || '') !== (b[date] || '')) out.push({ kind: 'turno', name, date, from: a[date] || '', to: b[date] || '' });
        }
        if ((before.notes[id] || '') !== (after.notes[id] || '')) out.push({ kind: 'nota', name });
    }
    const x = before.settings;
    const y = after.settings;
    if ((x.reparto || '') !== (y.reparto || '')) out.push({ kind: 'impostazione', name: 'Nome reparto' });
    if (['M', 'P', 'N'].some((k) => x.min[k] !== y.min[k])) out.push({ kind: 'impostazione', name: 'Copertura minima' });
    if (x.cycle !== y.cycle) out.push({ kind: 'impostazione', name: 'Sequenza di rotazione' });
    return out;
}

export function parseCycle(text) {
    const codes = String(text || '').toUpperCase().split(/[\s,;>-]+/).filter(Boolean);
    return codes.length && codes.length <= 60 && codes.every((c) => Object.hasOwn(BY_CODE, c)) ? codes : null;
}

export function statsFor(state, pid, days) {
    const out = { ore: 0, M: 0, P: 0, N: 0, riposi: 0, assenze: 0 };
    for (const d of days) {
        const code = state.shifts[pid]?.[d];
        const s = BY_CODE[code];
        if (!s) continue;
        out.ore += s.hours;
        if (s.work) out[code]++;
        else if (s.absence) out.assenze++;
        else out.riposi++;
    }
    return out;
}

export function coverage(state, date) {
    const c = { M: 0, P: 0, N: 0, assigned: 0 };
    for (const p of state.people) {
        const code = state.shifts[p.id]?.[date];
        if (!code) continue;
        c.assigned++;
        if (code in c) c[code]++;
    }
    return c;
}

/**
 * Controlli indicativi (riposo 11h e riposo settimanale, D.Lgs. 66/2003).
 * Non sostituiscono CCNL, deroghe e regolamento aziendale.
 */
export function findIssues(state, days) {
    const issues = [];
    if (!days.length) return issues;
    const inRange = new Set(days);
    for (const p of state.people) {
        const map = state.shifts[p.id] || {};
        let run = 0;
        for (let d = addDays(days[0], -7); d <= days[days.length - 1]; d = addDays(d, 1)) {
            const code = map[d];
            const prev = map[addDays(d, -1)];
            // S non è riposo settimanale: non interrompe la serie.
            run = code && (BY_CODE[code].work || code === 'S') ? run + 1 : 0;
            if (!inRange.has(d)) continue;
            if (prev === 'N' && (code === 'M' || code === 'P')) {
                issues.push({ level: 'alta', pid: p.id, date: d, text: `${BY_CODE[code].label} subito dopo una notte (manca lo smonto)` });
            } else if (prev === 'P' && code === 'M') {
                issues.push({ level: 'media', pid: p.id, date: d, text: 'Mattina dopo pomeriggio: riposo inferiore a 11 ore' });
            }
            if (run === 7) {
                issues.push({ level: 'alta', pid: p.id, date: d, text: '7° giorno consecutivo senza riposo' });
            }
        }
    }
    for (const d of days) {
        const c = coverage(state, d);
        if (!c.assigned) continue; // giorno non ancora pianificato
        const short = ['M', 'P', 'N'].filter((k) => c[k] < state.settings.min[k]);
        if (short.length) {
            issues.push({ level: 'media', pid: null, date: d, text: `Copertura sotto il minimo: ${short.map((k) => `${k} ${c[k]}/${state.settings.min[k]}`).join(', ')}` });
        }
    }
    return issues.sort((a, b) => a.date.localeCompare(b.date));
}

/** Applica una rotazione ciclica. Le assenze (ferie, 104, malattia, permessi) restano sempre. */
export function applyCycle(state, pid, days, codes, offset = 0, overwrite = true) {
    const map = state.shifts[pid] || (state.shifts[pid] = {});
    let changed = 0;
    days.forEach((d, i) => {
        const cur = map[d];
        if (cur && (BY_CODE[cur].absence || !overwrite)) return;
        const code = codes[(i + offset) % codes.length];
        if (cur !== code) { map[d] = code; changed++; }
    });
    return changed;
}

const csvCell = (v) => {
    let s = String(v);
    if (/^[=+\-@\t\r]/.test(s) && s !== '-') s = `'${s}`; // anti formula-injection
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCsv(state, days) {
    const giorni = ['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'];
    const rows = [['Operatore', 'Data', 'Giorno', 'Codice', 'Descrizione', 'Ore']];
    for (const p of state.people) {
        for (const d of days) {
            const code = state.shifts[p.id]?.[d] || '';
            const s = BY_CODE[code];
            rows.push([p.name, d, giorni[fromISO(d).getDay()], code || '-', s ? s.label : '', s ? s.hours : 0]);
        }
    }
    return '\uFEFF' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n');
}

/**
 * Fotografia di un solo mese: turni (reparto + personale), note operative (messaggi),
 * impostazioni. Adatta a risorsa Panzer Core (.turni cifrato).
 */
export function monthSnapshot(state, year, month) {
    const days = new Set(monthDays(year, month));
    const base = normalizeState(state);
    const out = emptyState();
    out.people = base.people.map((p) => ({ id: p.id, name: p.name }));
    out.settings = { ...base.settings, min: { ...base.settings.min } };
    out.updatedAt = base.updatedAt || Date.now();
    out.archive = {
        kind: 'month',
        year,
        month: month + 1,
        stamp: `${year}-${String(month + 1).padStart(2, '0')}`,
        reparto: base.settings.reparto || '',
        savedAt: Date.now()
    };
    for (const p of out.people) {
        const src = base.shifts[p.id] || {};
        const daysMap = {};
        for (const [d, code] of Object.entries(src)) {
            if (days.has(d) && Object.hasOwn(BY_CODE, code)) daysMap[d] = code;
        }
        out.shifts[p.id] = daysMap;
        if (base.notes[p.id]) out.notes[p.id] = base.notes[p.id];
    }
    if (base.viewSecret) out.viewSecret = base.viewSecret;
    return out;
}

const q = (v) => `'${String(v).replace(/\0/g, '').replace(/'/g, "''")}'`;

/** Script SQLite coerente con data/schema.sql: fotografia completa degli operatori esportati. */
export function toSql(state) {
    const out = ['-- Turnistica: esportazione dati (dialetto SQLite). Eseguire dopo data/schema.sql.',
        '-- ATTENZIONE: contiene dati sanitari in chiaro.', 'PRAGMA foreign_keys = ON;', 'BEGIN;'];
    for (const p of state.people) {
        out.push(`INSERT INTO operatore (id, nome) VALUES (${q(p.id)}, ${q(p.name)}) ON CONFLICT(id) DO UPDATE SET nome = excluded.nome;`);
        out.push(`DELETE FROM turno WHERE operatore_id = ${q(p.id)};`);
        out.push(`DELETE FROM nota WHERE operatore_id = ${q(p.id)};`);
        for (const [d, code] of Object.entries(state.shifts[p.id] || {}).sort()) {
            out.push(`INSERT INTO turno (operatore_id, data, codice) VALUES (${q(p.id)}, ${q(d)}, ${q(code)});`);
        }
        if (state.notes[p.id]) out.push(`INSERT INTO nota (operatore_id, testo) VALUES (${q(p.id)}, ${q(state.notes[p.id])});`);
    }
    out.push('COMMIT;', '');
    return out.join('\n');
}
