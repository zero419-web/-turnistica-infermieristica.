// SERVER FINTO per provare "Invia alla sede". Solo per prove sul proprio PC, con nomi inventati:
// niente autenticazione, niente database (tutto sparisce alla chiusura).
//   node tools/server-finto.js      poi apri http://localhost:8080  (turni ricevuti: /sede)
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT) || 8080;
const sessions = new Map();   // token -> { key, expires }, usabile una volta
const received = new Map();   // "reparto|mese" -> ultimo invio
const moduli = new Map();     // chiave -> ultimo modulo generico ricevuto
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
    '.webmanifest': 'application/manifest+json', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml',
    '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.pdf': 'application/pdf' };
const json = (res, code, body, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
// Zeroizzazione: chiavi e dati in transito si azzerano appena usati.
// Il testo già convertito in stringa (JavaScript non permette di azzerarlo) resta finché la memoria non viene liberata.
const wipe = (...buffers) => buffers.forEach((b) => b && b.fill(0));
const drop = (token) => { wipe(sessions.get(token)?.key); sessions.delete(token); };
setInterval(() => { for (const [token, s] of sessions) if (s.expires < Date.now()) drop(token); }, 30000).unref();

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function sede() {
    const blocks = [...received.values()].map((p) => `<h2>${esc(p.reparto)}, ${esc(p.mese)}</h2><p>Ricevuta n. <b>${esc(p.ricevuta)}</b>, ${esc(p.ricevuto)}: ${p.operatori.length} operatori</p><table>${
        p.operatori.map((o) => `<tr><th>${esc(o.nome)}</th>${Object.entries(o.turni).map(([d, c]) => `<td><small>${esc(d.slice(8))}</small><br><b>${esc(c)}</b></td>`).join('')}</tr>`).join('')}</table><details open><summary>Testo ricevuto</summary><pre>${esc(p.testo)}</pre></details>`);
    for (const [k, m] of moduli) blocks.push(`<h2>Modulo ${esc(k)}</h2><p>Ricevuta n. <b>${esc(m.ricevuta)}</b>, ${esc(m.ricevuto)}: ${m.byte} byte</p><pre>${esc(m.testo)}</pre>`);
    return `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="5"><title>Sede (server finto)</title>
<style>body{font:14px sans-serif;margin:24px}table{border-collapse:collapse}td,th{border:1px solid #999;padding:4px 8px;text-align:center}</style>
<h1>Sede: turni ricevuti (SERVER FINTO)</h1>${blocks.join('') || '<p>Ancora niente.</p>'}`;
}

function upload(req, res) {
    const session = sessions.get(req.headers['x-pwa-transfer-token']);
    sessions.delete(req.headers['x-pwa-transfer-token']); // monouso
    if (!session || session.expires < Date.now()) { wipe(session?.key); return json(res, 401, { error: 'token' }); }
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > 4 * 1024 * 1024 + 28) { c.fill(0); req.destroy(); } else chunks.push(c); });
    req.on('close', () => { wipe(session.key, ...chunks); }); // anche se l'invio si interrompe
    req.on('end', () => {
        let body = null, part = null, last = null, bytes = null;
        try {
            body = Buffer.concat(chunks);
            const d = crypto.createDecipheriv('aes-256-gcm', session.key, body.subarray(0, 12));
            d.setAuthTag(body.subarray(-16));
            part = d.update(body.subarray(12, -16));
            last = d.final();
            bytes = Buffer.concat([part, last]);
            let data = null;
            try { data = JSON.parse(bytes.toString('utf8')); } catch (_) {}
            const stamp = () => ({ ricevuta: crypto.randomBytes(4).toString('hex').toUpperCase(), ricevuto: new Date().toLocaleString('it-IT') });
            if (data?.tipo !== 'turni') {   // modulo generico: qualunque contenuto
                const item = String(req.headers['x-pwa-item'] || 'senza-nome').slice(0, 80);
                const receipt = { ...stamp(), impronta: crypto.createHash('sha256').update(bytes).digest('hex') };
                moduli.set(item, { ...receipt, byte: bytes.length, testo: bytes.toString('utf8').slice(0, 2000) });
                console.log(`Ricevuto modulo: ${item}, ${bytes.length} byte`);
                return json(res, 200, { status: 'SUCCESS', ...receipt });
            }
            if (!/^\d{4}-\d{2}$/.test(data.mese) || !Array.isArray(data.operatori)) throw new Error('formato');
            const receipt = {
                ...stamp(),
                operatori: data.operatori.length,
                turni: data.operatori.reduce((n, o) => n + Object.keys(o.turni).length, 0),
                impronta: crypto.createHash('sha256').update(bytes).digest('hex')
            };
            received.set(`${data.reparto}|${data.mese}`, { ...data, ricevuta: receipt.ricevuta, ricevuto: receipt.ricevuto, testo: JSON.stringify(data, null, 2) });
            console.log(`Ricevuti: ${data.reparto}, ${data.mese}, ${data.operatori.length} operatori`);
            json(res, 200, { status: 'SUCCESS', ...receipt });
        } catch (_) { json(res, 422, { error: 'dati non validi' }); }
        finally { wipe(session.key, body, part, last, bytes, ...chunks); }
    });
}

http.createServer((req, res) => {
    let url;
    try { url = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch (_) { return json(res, 400, {}); }
    if (req.method === 'POST' && url === '/api/crypto-handshake') {
        const key = crypto.randomBytes(32), token = crypto.randomBytes(16).toString('hex');
        sessions.set(token, { key, expires: Date.now() + 300000 });
        return json(res, 200, { status: 'HANDSHAKE_OK', sessionKeyRaw: key.toString('hex') }, { 'X-Session-Token': token });
    }
    if (req.method === 'POST' && url === '/api/secure-upload') return upload(req, res);
    if (req.method === 'GET' && url === '/sede') { res.writeHead(200, { 'Content-Type': TYPES['.html'] }); return res.end(sede()); }
    const file = path.join(ROOT, url === '/' ? 'index.html' : url);
    if (req.method !== 'GET' && req.method !== 'HEAD' || !file.startsWith(ROOT + path.sep)) return json(res, 404, {});
    fs.readFile(file, (err, data) => {
        if (err) return json(res, 404, {});
        res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
        res.end(req.method === 'HEAD' ? undefined : data);
    });
}).listen(PORT, '127.0.0.1', () => console.log(`App: http://localhost:${PORT}   Sede: http://localhost:${PORT}/sede`));
