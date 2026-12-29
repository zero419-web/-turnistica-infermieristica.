# 🩺 Turnistica Infermieristica PA

App web (PWA) per i turni di reparto, con dati cifrati sul dispositivo e uso anche senza rete. È un caso d'uso verticale di [Panzer-Core-Framework](https://github.com/zero419-web/Panzer-Core-Framework) (repository separato). Il Service Worker è alla versione **8.0**.

> **⚠️ Demo:** non è collaudata né sottoposta ad audit. Non inserire dati reali di salute o del personale. Non esiste un server reale: l'invio è simulato con `tools/server-finto.js`.

## Cosa fa

| Funzione | Come |
| :--- | :--- |
| **Caposala** | PIN di 16–32 caratteri; modifica i turni |
| **Consultazione** | Il collega entra con username e password, anche a caveau chiuso e offline. Sola lettura; `104`, `MAL` e `PERM` appaiono come `A` |
| **Salva / Carica** | Ultimo salvato, ultimo caricato o file `.turni`. Il caricamento sostituisce tutto |
| **Registro modifiche** | Tiene traccia delle variazioni; «Carica» non lo cancella |
| **Uscita** | Pulsante «Esci» per l'ospite, poi può entrare la caposala |
| **Ricevute** | «Cosa ho inviato alla sede» mostra ricevuta e contenuto spedito |
| **Invio alla sede** | Smart Upload nel Service Worker: codici esatti, senza note; si ritenta fino alla conferma, poi il mese è chiuso (salvo rettifica); automatico ogni 30 giorni per il mese finito |
| **Protezioni** | Avviso copia `.turni` dopo 7 giorni, PIN richiesto di nuovo per esportare in CSV o SQL, uscita dell'ospite dopo 10 minuti di inattività, controllo dell'orologio, cancellazione dopo 666 PIN errati |

## 📤 Smart Upload

Adattamento del Capitolo 7 (Smart Upload) della wiki. È **generico**: la turnistica è la prima app che lo usa.

1. La pagina invia con una normale richiesta `POST api/submit-modulo`.
2. Il Service Worker la trattiene (in chiaro non va in rete), la cifra e la mette in coda (IndexedDB).
3. Chiede al server una chiave effimera AES-256 e un token monouso (`/api/crypto-handshake`).
4. Ricifra i dati con quella chiave e li spedisce (`/api/secure-upload`).
5. Senza rete o server riprova in una **sessione di 8 minuti**, anche a caveau chiuso, con una chiave tenuta solo in RAM che apre solo i file in coda. Se il browser ferma il Service Worker, la coda resta cifrata e riparte al prossimo sblocco.
6. La chiave di sessione si cancella appena la coda è vuota, o alla scadenza.

Nella turnistica, a conferma ricevuta il mese è **chiuso**: si riapre solo con una **rettifica** chiesta dalla caposala. Il contenuto inviato si cancella dopo 30 giorni, la ricevuta resta. L'invio automatico riguarda solo il **mese finito**, mai la bozza in corso.

La chiave effimera viaggia nella risposta del server: **la protegge solo HTTPS**.

### Usarlo per un altro modulo

```js
if (!navigator.serviceWorker.controller) throw new Error('Service Worker non attivo'); // altrimenti i dati partono in chiaro
const risposta = await fetch('api/submit-modulo', {
  method: 'POST',
  headers: { 'X-Panzer-Key': 'richiesta-ferie-1' },
  body: JSON.stringify(dati)            // testo o binario, fino a 4 MB
});
```

| Intestazione | Significato |
| :--- | :--- |
| `X-Panzer-Key` | Nome dell'invio (`A-Z a-z 0-9 . _ -`, max 80). Se manca è casuale |
| `X-Panzer-Once: 1` | Dopo la conferma quel nome è chiuso |
| `X-Panzer-Amend: 1` | Rettifica voluta di un invio chiuso |

| Risposta | Significato |
| :--- | :--- |
| `200` | Ricevuto dal server |
| `202` | In coda, partirà da solo |
| `409` | Chiuso: serve la rettifica |
| `423` | Caveau chiuso: serve il PIN |
| `400` / `413` | Nome non valido, contenuto vuoto o troppo grande |

Sono accettati anche gli indirizzi del Panzer 8.0 (`api/secure-submit`, `submit-modulo`, `__panzer_smart_upload`). La pagina riceve il messaggio `UPLOAD_PROGRESS` a ogni invio confermato. Il server riceve il nome dell'invio nell'intestazione `X-PWA-Item`, leggibile: non metterci dati personali.

## Avvio

1. Esegui `node tools/server-finto.js` e apri `http://127.0.0.1:8080` (in produzione serve HTTPS).
2. Crea il PIN con la rete attiva e attendi qualche secondo: solo dopo l'app funziona offline.
3. Prima di ogni aggiornamento scarica la copia cifrata `.turni` (menu «Altro»); poi apri l'app con la rete, sblocca e attendi un minuto.

## Limiti

* Dati e account di consultazione valgono **solo sul dispositivo** dove sono stati creati.
* Se il PIN viene perso o cancellato, si recupera solo da un file `.turni` (il registro non è incluso).
* Per la consultazione offline il **programma** (non i turni) è salvato anche in chiaro: proteggi il PC con un account personale.
* Dopo «Termina sessione» i file già in coda **possono ancora partire**, entro la scadenza della sessione.
* Prima di un server vero servono HTTPS e autenticazione; lo scambio della chiave andrebbe rivisto (ad esempio con ECDH).

## Per grafica e UI

Lavora su `index.html`, `js/theme.js`, `PA_PWA.webmanifest`, `icon.svg`, `icon.png`, `icon-maskable.png`. Dopo ogni modifica aumenta la versione della cache in `ServiceWorker.js`.

**Non toccare senza coordinamento:** `ServiceWorker.js`, `js/SDK.js`, `js/sandbox_viewer.js`. Rispetto al motore originale, qui il Service Worker include anche Smart Upload, consultazione offline, aggiornamento senza perdita dei dati e soglia PIN a 666. A differenza del Panzer 8.0, qui non si accodano invii nuovi a caveau chiuso.

## File

* `index.html`, `ServiceWorker.js`, `PA_PWA.webmanifest`, `Res-PA-manifest.json`, `publiccode.yml`, `.htaccess`
* `js/`: `app.js`, `SDK.js`, `sandbox_viewer.js`, `theme.js`, `turni_model.js`, `turni_store.js`, `turnistica.js`
* `data/schema.sql` (export SQL), `tools/server-finto.js` (server di prova)

## Licenza

EUPL-1.2, vedi `publiccode.yml`.

### request catalogo AgID :
https://github.com/italia/catalogo-software/issues/69
