const { chromium, devices } = require('playwright'), { spawn, execFileSync } = require('child_process'), path = require('path'), fs = require('fs'), os = require('os'), assert = require('assert');
const root = path.resolve(__dirname, '../turni'), data = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-')), BASE = 'http://localhost:8123';
let server, n = 0; const ok = (c, m) => { assert.ok(c, m); console.log('ok', ++n, m); };
const startServer = async () => { server = spawn('php', ['-S', 'localhost:8123', '-t', root], { env: { ...process.env, PANZER_DATA: data, PHP_CLI_SERVER_WORKERS: '6' }, stdio: 'ignore', detached: true }); for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/index.html'); return; } catch (_) { await new Promise(r => setTimeout(r, 100)); } } };
const stopServer = () => process.kill(-server.pid);
// client "grezzo": prova i permessi senza passare dall'interfaccia
async function raw(user, pw) {
  const r = await fetch(BASE + '/api.php?a=login', { method: 'POST', headers: { 'X-Panzer': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ username: user, password: pw }) });
  const cookie = (r.headers.get('set-cookie') || '').split(';')[0], state = await r.json();
  const post = async (a, body, csrf = state.csrf) => { const x = await fetch(BASE + '/api.php?a=' + a, { method: 'POST', headers: { cookie, 'X-Panzer': '1', 'X-CSRF': csrf, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: x.status, json: await x.json() }; };
  return { status: r.status, state, post };
}
(async () => {
  await startServer();
  const browser = await chromium.launch(), errors = [];
  const open = async (opts) => { const c = await browser.newContext(opts || { viewport: { width: 1500, height: 950 }, acceptDownloads: true }); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); await p.goto(BASE + '/'); await p.waitForSelector('#u'); return p; };
  const month = async p => { await p.fill('#month', '2027-01'); await p.locator('#month').dispatchEvent('change'); };
  const login = async (p, u, pw) => { await p.fill('#u', u); await p.fill('#p', pw); await p.click('#enter'); await p.waitForSelector('#grid-wrap'); await month(p); };
  const cell = (p, r, c) => p.locator(`td[data-r="${r}"][data-c="${c}"]`), txt = (p, r, c) => cell(p, r, c).textContent();
  const saved = p => p.waitForTimeout(700);
  const set = async (p, r, c, code) => { await cell(p, r, c).click(); await p.click(`[data-code="${code}"]`); };
  const a = await open();
  await a.fill('#u', 'admin'); await a.fill('#p', 'AdminProva123'); await a.fill('#p2', 'AdminProva123'); await a.click('#enter'); await a.waitForSelector('#grid-wrap'); await month(a);
  ok(fs.existsSync(path.join(data, 'turni.sqlite')), 'configurazione: database SQLite creato fuori dalla cartella web');
  await set(a, 0, 0, '104'); await saved(a); await a.reload(); await a.waitForSelector('#u'); await login(a, 'admin', 'AdminProva123');
  ok(await txt(a, 0, 0) === '104', 'turno salvato sul server');
  await cell(a, 1, 0).click(); await a.keyboard.type('n'.repeat(30)); await a.waitForTimeout(5000); await a.reload(); await a.waitForSelector('#u'); await login(a, 'admin', 'AdminProva123');
  ok(await a.locator('td[data-r="1"].c-N').count() === 30, '30 modifiche a raffica: tutte salvate');
  await a.click('#draft'); await a.waitForTimeout(2000); ok(await a.locator('td[data-r]:text-is("")').count() === 0, 'bozza del mese salvata');

  await a.click('#tab-admin');
  const add = async (name, role, pw) => { await a.click('#add-user'); await a.fill('#dlg [name=username]', name); await a.selectOption('#dlg [name=role]', role); if (role === 'coord') await a.check('#dlg [name=dept] >> nth=0'); await a.fill('#dlg [name=p1]', pw); await a.fill('#dlg [name=p2]', pw); await a.click('#dlg-ok'); await a.waitForSelector(`tr[data-user="${name}"]`); await a.waitForSelector('#dlg', { state: 'hidden' }); };
  await add('coord', 'coord', 'CoordProva123'); await add('guarda', 'user', 'Guarda123');
  await a.click('#add-dept'); await a.fill('#dlg [name=n]', 'Chirurgia prova'); await a.click('#dlg-ok'); await saved(a);
  ok(await a.locator('#dept option').count() === 2, 'account e secondo reparto creati');
  await a.click('#tab-turni'); await a.selectOption('#dept', { label: 'Reparto di prova (dati inventati)' });

  const b = await open(); await login(b, 'coord', 'CoordProva123');
  // celle diverse insieme: si salvano entrambe
  await set(a, 0, 3, 'F'); await set(b, 0, 4, 'RC'); await a.waitForTimeout(7000);
  ok(await txt(a, 0, 3) === 'F' && await txt(a, 0, 4) === 'RC' && await txt(b, 0, 3) === 'F' && await txt(b, 0, 4) === 'RC', 'due utenti su celle diverse: entrambe salvate e visibili a tutti');

  // stessa cella: vince la prima, la seconda viene avvisata
  const s1 = await raw('admin', 'AdminProva123'), s2 = await raw('coord', 'CoordProva123');
  const who = s1.state.data.staff[0].id, old = s1.state.data.shifts[who]['2027-01-10'];
  const [r1, r2] = await Promise.all([s1.post('ops', { ops: [{ op: 'cell', staff: who, day: '2027-01-10', old, v: 'AGG' }] }), s2.post('ops', { ops: [{ op: 'cell', staff: who, day: '2027-01-10', old, v: 'PR' }] })]);
  ok(r1.json.conflicts.length + r2.json.conflicts.length === 1, 'stessa cella nello stesso istante: una accettata, una respinta');
  // 40 scritture contemporanee su celle diverse
  const many = await Promise.all(Array.from({ length: 40 }, (_, i) => (i % 2 ? s1 : s2).post('ops', { ops: [{ op: 'cell', staff: s1.state.data.staff[i % 10].id, day: '2027-03-' + String(1 + Math.floor(i / 10)).padStart(2, '0'), old: '', v: 'M' }] })));
  const fresh = (await raw('admin', 'AdminProva123')).state.data.shifts;
  ok(many.every(x => x.status === 200) && Object.values(fresh).reduce((t, d) => t + Object.keys(d).filter(k => k.startsWith('2027-03')).length, 0) === 40, '40 scritture simultanee: nessuna persa, nessun errore di database occupato');

  const g = await open(); await login(g, 'guarda', 'Guarda123');
  ok(await txt(g, 0, 0) === 'A' && await g.locator('.palette, #draft, #tab-admin, .hours').count() === 0, 'consultazione: 104 mascherato, nessun comando');
  const s3 = await raw('guarda', 'Guarda123');
  ok(!JSON.stringify(s3.state.data).includes('"104"') && Object.keys(s3.state.data.users).length === 1 && s3.state.data.log.length === 0, 'il server non invia motivi, account e registro a chi consulta');
  ok((await s3.post('ops', { ops: [{ op: 'cell', staff: who, day: '2027-01-02', old: '', v: 'M' }] })).status === 403, 'il server rifiuta le scritture di chi consulta');
  ok((await s2.post('ops', { ops: [{ op: 'cfg', value: s2.state.data.cfg }] })).status === 403 && (await s2.post('ops', { ops: [{ op: 'staff', id: 'abcdef123', value: { name: 'x', dept: s1.state.data.depts.find(d => d.name.startsWith('Chirurgia'))?.id || (await raw('admin', 'AdminProva123')).state.data.depts.find(d => d.name.startsWith('Chirurgia')).id }, old: null }] })).status === 403, 'coordinatore: niente regole né reparti non assegnati');
  ok((await s1.post('ops', { ops: [] }, 'falso')).status === 403, 'richiesta senza token valido rifiutata');
  ok((await fetch(BASE + '/api.php?a=state')).status === 401, 'senza accesso non si legge nulla');

  // offline: copia cifrata in sola lettura
  await a.click('#tab-admin'); const [dl] = await Promise.all([a.waitForEvent('download'), a.click('#backup')]);
  ok(fs.readFileSync(await dl.path()).subarray(0, 15).toString() === 'SQLite format 3', 'backup del database scaricato');
  await g.evaluate(() => navigator.serviceWorker.ready); await g.reload(); await g.waitForSelector('#u'); await login(g, 'guarda', 'Guarda123'); await g.waitForTimeout(1500);
  stopServer(); await g.context().setOffline(true); await g.reload(); await g.waitForSelector('#note');
  await g.fill('#u', 'guarda'); await g.fill('#p', 'sbagliata123'); await g.click('#enter'); await g.waitForFunction(() => /Nessuna copia/.test(document.querySelector('#login-error').textContent));
  ok(true, 'offline con password errata: la copia non si apre');
  await login(g, 'guarda', 'Guarda123');
  ok(await txt(g, 0, 0) === 'A' && /Copia offline/.test(await g.textContent('#chip')) && await g.locator('.palette').count() === 0, 'server spento: consultazione dalla copia cifrata, solo lettura');
  const disk = await g.evaluate(() => new Promise(res => { const r = indexedDB.open('panzer_turni_copia'); r.onsuccess = () => { const q = r.result.transaction('kv').objectStore('kv').getAll(); q.onsuccess = () => res(new TextDecoder().decode(q.result[0].ct)); }; }));
  ok(!disk.includes('Infermiere'), 'copia sul dispositivo cifrata');
  await g.context().setOffline(false); await startServer();
  // account disattivato: esce subito
  const s4 = await raw('admin', 'AdminProva123'); const gid = Object.entries(s4.state.data.users).find(([, u]) => u.username === 'guarda')[0];
  const s5 = await raw('guarda', 'Guarda123');
  await s4.post('ops', { ops: [{ op: 'user', id: gid, value: { username: 'guarda', role: 'user', depts: [], active: false } }] });
  ok((await s5.post('password', { old: 'Guarda123', new: 'Altra12345' })).status === 401 && (await raw('guarda', 'Guarda123')).status === 401, 'account disattivato: sessione chiusa e accesso negato');
  for (let i = 0; i < 3; i++) await raw('coord', 'sbagliata-sbagliata');
  ok(/Troppi tentativi/.test((await raw('coord', 'CoordProva123')).state.error), 'tentativi ripetuti: attesa, nessuna cancellazione');

  const m = await open(devices['Pixel 7']); await login(m, 'admin', 'AdminProva123');
  await cell(m, 0, 1).tap(); await m.locator('[data-code="M"]').tap(); await saved(m);
  ok(await m.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'telefono emulato: funziona, senza scorrimento orizzontale');
  await login(await open(), 'admin', 'AdminProva123');
  await a.screenshot({ path: path.join(__dirname, 'schermata.png') });
  ok(errors.length === 0, 'nessun errore JavaScript ' + errors.join('|'));
  await browser.close(); stopServer();
})().catch(e => { console.error('FALLITO dopo', n, e.message.slice(0, 700)); try { stopServer(); } catch (_) {} process.exit(1); });
