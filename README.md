# 🎨 Turnistica-Panzer-Bootstrap-UX — Demo Applicativa (Studenti della Grafica & PA)

> **⚠️ Avviso Demo / Perimetro Operativo:** Questa è una **demo applicativa** (esempio verticale) basata sull'esoscheletro **Panzer-Core-Framework**. L'infrastruttura locale (caveau, Service Worker, SDK, visore sandbox e gestione turni) è presente e **non effettua invii verso server esterni reali** (il canale di trasmissione verso backend è assente/simulato tramite `tools/server-finto.js`). I documenti, gli stemmi e i dati di esempio inclusi sono segnaposto: **non utilizzare in produzione o per dati clinici/personali reali**.

## 🔗 Progetto di Riferimento (Core)

* 🏛️ **Core Engine / Framework:** [Panzer-Core-Framework](https://github.com/zero419-web/Panzer-Core-Framework) (repository separato; questo progetto è un caso d'uso verticale e non modifica lo scope del motore ufficiale).

---

## 🎯 A chi è rivolta questa demo

* **👨‍🎨 Studenti della Grafica & UI/UX:** per lavorare su identità visiva, gerarchia tipografica, icone, temi, stati di interfaccia e impaginazione documentale su un caso PA realistico, senza dover ricostruire da zero la base offline/zero-trust.
* **🏛️ Valutatori / Referenti PA:** per osservare come l'esoscheletro Panzer possa ospitare un flusso di turnistica infermieristica mantenendo i dati sul perimetro locale senza esfiltrazione esterna.

---

## 🛡️ Cosa c'è davvero (e cosa no)

| Ambito | Stato nella Demo | Note |
| :--- | :--- | :--- |
| **Esoscheletro Panzer (`ServiceWorker.js`, `SDK.js`, `sandbox_viewer.js`)** | ✅ Presente | Isolamento, cache/caveau locale, controlli e visore sandbox integrati |
| **Logica turni locale (`turni_model.js`, `turni_store.js`, `turnistica.js`)** | 🧪 Beta / Parziale | Base applicativa in evoluzione, da completare per eventuali collaudi |
| **Invio dati verso backend esterno reale** | ⛔ Assente / Mock | Nessun invio reale; eventuale simulazione locale via `tools/server-finto.js` |
| **Asset istituzionali (`RES_DATAS/`, `SOSTITUISCI.txt`)** | 🧩 Segnaposto | Da sostituire o bonificare prima di qualsiasi riuso formale |

---

## 🧩 Perimetro di Lavoro per gli Studenti della Grafica

* **Identità visiva & icone:** `icon.png`, `icon-maskable.png`, `sw_logo.svg`, `Panzer-Core-Framework_Logo_PA.svg`.
* **Materiali in `RES_DATAS/img/`:** revisione estetica di `stemma_ufficiale.jpeg` e `banner_trasparenza.jpeg` (rispettando i vincoli di trasparenza e licenza).
* **Temi & layout:** `index.html`, `js/theme.js`, `PA_PWA.webmanifest`, coerenza contrasti, stati di avviso e visore.
* **Documenti di prova (`RES_DATAS/pdf/`):** verifica della resa visiva in `sandbox_viewer.js`.

### 🚫 Cosa non toccare senza coordinamento
* Logica crittografica, regole di sicurezza del caveau e allineamento del core (`ServiceWorker.js`, `SDK.js`, `sandbox_viewer.js`), salvo revisione concordata con il repository principale.

---

## 📁 Struttura del Pacchetto (Estratto)

* `index.html`, `PA_PWA.webmanifest`, `Res-PA-manifest.json`, `publiccode.yml`, `.htaccess`
* `js/` (`app.js`, `SDK.js`, `sandbox_viewer.js`, `theme.js`, `turni_model.js`, `turni_store.js`, `turnistica.js`)
* `RES_DATAS/` (`img/`, `pdf/`)
* `data/schema.sql`, `tools/server-finto.js`, `tools/indicizza_documenti.py`, `test/e2e.js`, `SOSTITUISCI.txt`

---

## 🚀 Avvio Locale (Test & Grafica)

1. Avvia un server locale su `localhost` (contesto sicuro per PWA/Service Worker) oppure usa `tools/server-finto.js` per simulare le risposte.
2. Verifica i flussi grafici e la consultazione nel visore sandbox senza inserire dati reali.
3. Esegui i controlli in `test/e2e.js` e tieni traccia delle sostituzioni elencate in `SOSTITUISCI.txt`.