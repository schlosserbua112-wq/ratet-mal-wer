# Ratet mal wer

Ein albernes Browser-Partyspiel für die eigene LAN-Party. Jeder spielt an seinem eigenen Gerät, beigetreten wird per Link und Raumcode. Gespielt wird mit **2 bis 8 Spielern**, die Oberfläche ist auf Deutsch.

## So funktioniert's

Ein zufälliger Spieler, der **Schreiber**, bekommt heimlich eine Aussage und den Namen eines Mitspielers, zum Beispiel „Das kannst du besser als **Jonas**“. Er schreibt eine Antwort dazu, etwa „Im Dunkeln den Kühlschrank finden“. Die anderen sehen nur einen Teil davon und müssen den fehlenden Teil erraten.

### Spielvarianten (Host wählt in der Lobby)

1. **Aussage raten (mit Bluffs):** Alle sehen Antwort und Name. Jeder erfindet eine falsche Aussage als Bluff. Danach wird aus echter Aussage, Bluffs und eingestreuten Köder-Aussagen die echte gesucht. Den eigenen Bluff kann man nicht wählen.
2. **Person raten:** Alle sehen die Aussage (der Name steht als „???“ da) und die Antwort und tippen auf die gemeinte Person. Keine Bluff-Phase.
3. **Gemischt (Standard):** Jede Runde zufällig Variante 1 oder 2.

### Punkte

| Ereignis | Punkte |
|---|---|
| Richtig geraten | +2 |
| Pro Spieler, der auf deinen Bluff reinfällt | +1 |
| Schreiber, wenn manche, aber nicht alle richtig liegen | +3 |
| Schreiber bei nur einem Rater, wenn der richtig liegt | +2 |

Am Ende gibt es eine Rangliste mit den Titeln **„Gedankenleser“** (am häufigsten richtig) und **„Bluff-Profi“** (die meisten reingelegt).

### Einstellungen und Sonderfälle

- **Promis & Fantasiefiguren** wie „Toaster-Toni“, „Oma Gerda“ oder „Goldfisch Günther“ als zusätzliche Ziele (Schalter in der Lobby, standardmäßig an). Bei „Person raten“ mit nur 2 Spielern sind sie automatisch dabei.
- Zu zweit gibt es immer genug Köder-Aussagen, damit es nicht trivial wird.
- Rundenzahl einstellbar: 4 bis 20, Standard 8.
- Schreiber wird reihum gewählt, wer am wenigsten geschrieben hat, ist dran.
- 30 eingebaute Aussagen mit Platzhalter `___` für den Namen, z. B. „Das würde ___ niemals öffentlich zugeben“.

## Stand und Pläne

- [x] Erste Version als Claude-Artifact (einzelne HTML-Seite, Mehrspieler über claude.ai)
- [ ] Eigene Server-Version: Node 22 ohne Abhängigkeiten, Server-Sent Events + POST, Spiellogik serverseitig, Reconnect per Token, Docker + docker-compose, Reverse-Proxy-Beispiele (Caddy/nginx). Dann braucht niemand mehr ein Claude-Konto.
- [ ] Fragenkatalog: eigene Aussagen hinzufügen, gespeichert in `/data/katalog.json`
- [ ] Design-Stil auswählen und übernehmen
