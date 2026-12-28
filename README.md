# 🩺 Turnistica Infermieristica PA

App web (PWA) per i turni di reparto, con dati cifrati sul dispositivo e uso anche senza rete. È un caso d'uso verticale di [Panzer-Core-Framework](https://github.com/zero419-web/Panzer-Core-Framework) (repository separato).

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

Adattamento del Capitolo 7 (Smart Upload) della wiki.

1. I dati entrano in una coda cifrata (IndexedDB).
2. Il Service Worker chiede al server una chiave effimera AES-256 e un token monouso (`/api/crypto-handshake`).
3. Ricifra i dati con quella chiave e li spedisce (`/api/secure-upload`).
4. Senza rete o server riprova in una **sessione di 8 minuti**, anche a caveau chiuso, con una chiave tenuta solo in RAM che apre solo i file in coda. Se il browser ferma il Service Worker, la coda resta cifrata e riparte al prossimo sblocco.
5. La chiave di sessione si cancella appena la coda è vuota, o alla scadenza.
6. A conferma ricevuta il mese è **chiuso**: si riapre solo con una **rettifica** chiesta dalla caposala. Il contenuto inviato si cancella dopo 30 giorni, la ricevuta resta.

L'invio automatico riguarda solo il **mese finito**, mai la bozza in corso.

La chiave effimera viaggia nella risposta del server: **la protegge solo HTTPS**.

## Avvio

1. Esegui `node tools/server-finto.js` e apri `http://127.0.0.1:8080` (in produzione serve HTTPS).
2. Crea il PIN con la rete attiva e attendi qualche secondo: solo dopo l'app funziona offline.

## Limiti

* Dati e account di consultazione valgono **solo sul dispositivo** dove sono stati creati.
* Se il PIN viene perso o cancellato, si recupera solo da un file `.turni` (il registro non è incluso).
* Per la consultazione offline il **programma** (non i turni) è salvato anche in chiaro: proteggi il PC con un account personale.
* Dopo «Termina sessione» i file già in coda **possono ancora partire**, entro la scadenza della sessione.
* Prima di un server vero servono HTTPS e autenticazione; lo scambio della chiave andrebbe rivisto (ad esempio con ECDH).

## Per grafica e UI

Lavora su `index.html`, `js/theme.js`, `PA_PWA.webmanifest`, `icon.svg`, `icon.png`, `icon-maskable.png`. Dopo ogni modifica aumenta la versione della cache in `ServiceWorker.js`.

**Non toccare senza coordinamento:** `ServiceWorker.js`, `js/SDK.js`, `js/sandbox_viewer.js`. Rispetto al motore originale, qui il Service Worker include anche Smart Upload, consultazione offline e soglia PIN modificata.

## File

* `index.html`, `ServiceWorker.js`, `PA_PWA.webmanifest`, `Res-PA-manifest.json`, `publiccode.yml`, `.htaccess`
* `js/`: `app.js`, `SDK.js`, `sandbox_viewer.js`, `theme.js`, `turni_model.js`, `turni_store.js`, `turnistica.js`
* `data/schema.sql` (export SQL), `tools/server-finto.js` (server di prova)

## Licenza

EUPL-1.2, vedi `publiccode.yml`.

### request catalogo AgID :
https://github.com/italia/catalogo-software/issues/69
