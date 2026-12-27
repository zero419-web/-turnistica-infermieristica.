# 🩺 Turnistica Infermieristica PA

App web (PWA) per i turni di reparto, con dati cifrati sul dispositivo e uso anche senza rete. È un caso d'uso verticale di [Panzer-Core-Framework](https://github.com/zero419-web/Panzer-Core-Framework) (repository separato).

> **⚠️ Demo:** non è collaudata né sottoposta ad audit. Non inserire dati reali di salute o del personale. Non esiste un server reale: l'invio è simulato con `tools/server-finto.js`.

## Cosa fa

| Funzione | Come |
| :--- | :--- |
| **Caposala** | PIN di 16–32 caratteri; modifica i turni |
| **Consultazione** | Il collega entra con username e password, anche a caveau chiuso e offline. Sola lettura; `104`, `MAL` e `PERM` appaiono come `A` |
| **Salva / Carica** | Ultimo salvato, ultimo caricato o file `.turni`. Il caricamento sostituisce tutto |
| **Registro modifiche** | Tiene traccia delle variazioni |
| **Invio alla sede** | Codici esatti, senza note; automatico ogni 30 giorni all'apertura con PIN. Il contenuto inviato si cancella dopo 30 giorni, la ricevuta resta |
| **Protezioni** | Avviso copia `.turni` dopo 7 giorni, uscita dell'ospite dopo 10 minuti di inattività, controllo dell'orologio, cancellazione dopo 666 PIN errati |

## Avvio

1. Esegui `node tools/server-finto.js` e apri `http://127.0.0.1:8080` (in produzione serve HTTPS).
2. Crea il PIN con la rete attiva e attendi qualche secondo: solo dopo l'app funziona offline.

## Limiti

* Dati e account di consultazione valgono **solo sul dispositivo** dove sono stati creati.
* Se il PIN viene perso o cancellato, si recupera solo da un file `.turni` (il registro non è incluso).
* Per la consultazione offline il **programma** (non i turni) è salvato anche in chiaro: proteggi il PC con un account personale.
* Prima di un server vero servono HTTPS, autenticazione e revisione della cifratura di invio.

## Per grafica e UI

Lavora su `index.html`, `js/theme.js`, `PA_PWA.webmanifest`, `icon.svg`, `icon.png`, `icon-maskable.png`. Dopo ogni modifica aumenta la versione della cache in `ServiceWorker.js`.

**Non toccare senza coordinamento:** `ServiceWorker.js`, `js/SDK.js`, `js/sandbox_viewer.js`. Rispetto al motore originale, qui il Service Worker include anche invio differito, consultazione offline e soglia PIN modificata.

## File

* `index.html`, `ServiceWorker.js`, `PA_PWA.webmanifest`, `Res-PA-manifest.json`, `publiccode.yml`, `.htaccess`
* `js/`: `app.js`, `SDK.js`, `sandbox_viewer.js`, `theme.js`, `turni_model.js`, `turni_store.js`, `turnistica.js`
* `data/schema.sql` (export SQL), `tools/server-finto.js` (server di prova)

## Licenza

EUPL-1.2, vedi `publiccode.yml`.
