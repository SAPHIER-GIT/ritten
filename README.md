# Ritten

Kilometeradministratie voor een privéauto, als app op het beginscherm van je iPhone. Zonder server: alles staat op het toestel (IndexedDB).

- START en STOP leggen alleen tijd en plek vast. De telefoon mag onderweg op slot. De afstand is de berekende rijroute (OSRM), niet de gereden route; aanpassen kan altijd.
- Alleen voor de inkomstenbelasting. Thuis <-> kantoor telt mee, thuis <-> loondienst niet. Regels staan in `js/core.js`.
- Extern gaan alleen coördinaten en ingetypte adressen, naar OpenStreetMap Nominatim en OSRM.
- De gegevens horen bij het webadres. Verhuis je de app naar een ander adres: eerst een back-up maken, daar terugzetten.

Online zetten: GitHub Pages (branch `main`, map `/`) of een andere host met https. Er is geen bouwstap.
Bij een nieuwe versie: verhoog `CACHE` in `sw.js`.

Tests: `npm test`. Bibliotheken in `vendor/`: SheetJS (Apache-2.0), jsPDF en jsPDF-AutoTable (MIT).
