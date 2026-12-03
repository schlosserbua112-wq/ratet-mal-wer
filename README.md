<p align="center"><img src="public/logo.svg" alt="Petze" width="360"></p>

# Petze

*Wer hat's gesagt?* (früher „Ratet mal wer“)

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

### Schreiber nerven

Während der Schreiber seine Antwort tippt, können die anderen ihre **Punkte einlösen**, um ihn zu stören. Jeder Effekt kostet 1 bis 3 Punkte vom eigenen Punktestand (in der ersten Runde hat also noch niemand etwas zum Ausgeben):

| Effekt | Kosten | Was passiert beim Schreiber |
|---|---|---|
| 📯 Tröte | 1 | Lautes Tröten, der Inhalt quetscht sich |
| ⏰ Zeitdruck | 1 | Ein falscher Countdown tickt runter |
| 🪰 Fliege | 1 | Eine Fliege summt über den Bildschirm, antippen erschlägt sie |
| 📝 Klebezettel | 1 | Ein Zettel mit einem Spruch klebt auf dem Bildschirm, antippen reißt ihn ab |
| 💥 Erdbeben | 2 | Alles wackelt und rumpelt, Handys vibrieren |
| 🧈 Rutschig | 2 | 8 Sekunden lang verrutscht der Inhalt bei jedem Klick und Tastendruck |
| 🏃 Knopf flieht | 2 | Der Abschicken-Knopf weicht bis zu 4-mal aus |
| 🙃 Kopfstand | 3 | Der Inhalt steht kurz gespiegelt oder auf dem Kopf |
| ⚡ Flackern | 3 | Der Bildschirm flackert 2 Sekunden lang |

Der getippte Text geht dabei nie verloren, Effekte hören nach ein paar Sekunden auf, und Enter schickt immer ab. Pro Spieler gibt es nach jedem Effekt 1,5 Sekunden Pause. Am Ende gibt es zusätzlich den Titel **„Nervensäge“** für die meisten verbratenen Punkte. Töne kommen per Web Audio direkt aus dem Browser.

Der Host stellt in der Lobby ein: **An, mit Flackern** (Standard), **An, ohne Flackern** oder **Aus**. Das Flackern bleibt bei 2 Wechseln pro Sekunde, ohne rotes Blitzen, mit mindestens 5 Sekunden Pause zwischen zwei Flacker-Effekten. Ist im System „Bewegung reduzieren“ eingeschaltet, gibt es weder Flackern noch Wackeln, nur die Töne.

### Einstellungen und Sonderfälle

- **Promis & Fantasiefiguren** wie „Toaster-Toni“, „Oma Gerda“ oder „Goldfisch Günther“ als zusätzliche Ziele (Schalter in der Lobby, standardmäßig an). Bei „Person raten“ mit nur 2 Spielern sind sie automatisch dabei.
- Zu zweit gibt es immer genug Köder-Aussagen, damit es nicht trivial wird.
- Rundenzahl einstellbar: 4 bis 20, Standard 8.
- Schreiber wird reihum gewählt, wer am wenigsten geschrieben hat, ist dran.
- 245 eingebaute Aussagen mit dem Platzhalter `NAME` für den Spielernamen, z. B. „Das würde NAME niemals öffentlich zugeben“.

### Fragenkatalog

Unter `/katalog` (Link auf der Startseite und in der Lobby) stehen alle Aussagen. Dort kann man jede Aussage direkt ändern oder löschen und neue hinzufügen; auch in der Lobby gibt es ein Eingabefeld dafür. `NAME` (in Großbuchstaben) markiert die Stelle für den Spielernamen, alte Schreibweisen wie `___` oder `{NAME}` werden automatisch umgewandelt.

**Mit Excel bearbeiten:** „Als Excel herunterladen“ liefert eine .xlsx mit den Spalten Aussage, Von und ID. In Excel, LibreOffice oder Google Tabellen bearbeiten, Zeilen löschen oder neue unten anfügen (ID leer lassen) und über „Excel hochladen“ zurückspielen. Beim Hochladen gibt es zwei Möglichkeiten:

- **ersetzt alles:** Die Tabelle ist danach der komplette Katalog. Der alte Stand wird vorher als `katalog.json.vor-import-<zeit>` gesichert.
- **ergänzt nur:** Nur Aussagen, die es noch nicht gibt, kommen dazu.

Zeilen ohne `NAME`, mit mehr als einem `NAME`, unter 10 oder über 140 Zeichen sowie Doppelte werden übersprungen und mit Zeilennummer angezeigt. Ist das Passwort `KATALOG_PASSWORT` gesetzt, brauchen Bearbeiten, Löschen und Hochladen dieses Passwort; neue Aussagen hinzufügen geht weiterhin ohne.

## Selbst hosten

Der Server ist ein einzelner Node-Prozess ohne Abhängigkeiten. Die Spiellogik läuft komplett auf dem Server, jeder Spieler bekommt nur den Teil des Zustands, den er sehen darf. Live-Updates kommen per Server-Sent Events, Eingaben gehen per POST zurück. Wer die Seite neu lädt oder kurz das WLAN verliert, ist über ein Token im Browser automatisch wieder im Raum.

### Lokal starten (Node 22)

```sh
npm start            # http://localhost:3000
npm test             # Tests mit node --test
```

Im LAN reicht das schon: Alle öffnen `http://<IP-des-Rechners>:3000`.

### Mit Docker auf dem VPS

```sh
git clone https://github.com/schlosserbua112-wq/ratet-mal-wer.git
cd ratet-mal-wer
docker compose up -d --build
```

Der Container lauscht dann nur auf `127.0.0.1:3000`, nach außen geht es über den Reverse-Proxy (siehe unten). Ohne Proxy in `docker-compose.yml` die Zeile unter `ports` auf `"3000:3000"` ändern. Aktualisieren: `git pull && docker compose up -d --build`.

Unter `/data` hängt ein Docker-Volume, dort liegt der Fragenkatalog (`/data/katalog.json`). Beim ersten Start wird er mit den eingebauten Aussagen gefüllt. Neue eingebaute Aussagen aus späteren Updates kommen nicht automatisch in einen bestehenden Katalog, damit eigene Änderungen nicht überschrieben werden. Sie lassen sich per Excel mit „ergänzt nur“ nachladen. Er übersteht Neustarts und Updates. Laufende Räume liegen nur im Speicher, ein Neustart beendet sie.

**Fragenkatalog sichern:** Am einfachsten über „Als Excel herunterladen“ auf `/katalog`. Die Rohdatei holt `docker compose cp ratet-mal-wer:/data/katalog.json .` heraus. Ohne Docker legt `KATALOG_DATEI` den Pfad fest (der Ordner muss beschreibbar sein).

### Mit Coolify

1. Beim Domain-Anbieter einen A-Eintrag für die gewünschte (Sub-)Domain auf die IP des Servers setzen, z. B. `ratetmal.example.de`.
2. In Coolify: Projekt öffnen, **+ New** → **Public Repository**, URL `https://github.com/schlosserbua112-wq/ratet-mal-wer`, Branch `main`, Build Pack **Dockerfile**.
3. Unter **General**: bei **Domains** `https://ratetmal.example.de` eintragen, **Ports Exposes** `3000`, **Ports Mappings** leer lassen (Coolifys Proxy leitet weiter).
4. Unter **Environment Variables**: `TRUST_PROXY=1` und `KATALOG_PASSWORT=…` (bei beiden „Build Variable“ bzw. „Available at Buildtime“ abwählen).
5. Unter **Persistent Storage**: **+ Add** → Volume, Zielpfad `/data`. Sonst ist der Fragenkatalog nach jedem Deploy wieder auf Anfang.
6. **Deploy**. Aktualisieren über **Redeploy**, oder automatisch bei jedem Push, wenn das Repo über eine GitHub App in Coolify verbunden ist.

Server-Sent Events laufen durch Coolifys Traefik ohne weitere Einstellung. Bleibt das Spiel trotzdem hängen (Lobby aktualisiert sich nicht), unter **Advanced** die Gzip-Kompression abschalten.

### Einstellungen (Umgebungsvariablen)

| Variable | Standard | Bedeutung |
|---|---|---|
| `PORT` | `3000` | Port des Servers |
| `HOST` | `0.0.0.0` | Adresse, auf der gelauscht wird |
| `TRUST_PROXY` | aus | `1` setzen, wenn ein Reverse-Proxy davor steht (echte IP aus `X-Forwarded-For` für das Anfrage-Limit) |
| `MAX_ROOMS` | `200` | Höchstzahl gleichzeitig offener Räume |
| `ROOM_IDLE_MINUTES` | `120` | Räume ohne Verbindung werden nach dieser Zeit gelöscht |
| `KATALOG_DATEI` | `/data/katalog.json` | Datei für den Fragenkatalog |
| `KATALOG_PASSWORT` | leer | Wenn gesetzt, brauchen Bearbeiten, Löschen und Excel-Upload dieses Passwort. Auf einem öffentlich erreichbaren Server empfohlen. |

### Reverse-Proxy

Wichtig für Server-Sent Events: Der Proxy darf die Antwort nicht puffern und muss lange offene Verbindungen erlauben. Der Server schickt alle 20 Sekunden ein Lebenszeichen.

**Caddy** (holt das HTTPS-Zertifikat automatisch):

```caddyfile
ratetmal.example.de {
	reverse_proxy 127.0.0.1:3000 {
		flush_interval -1
	}
}
```

**nginx:**

```nginx
server {
    listen 443 ssl;
    server_name ratetmal.example.de;
    # ssl_certificate ... / ssl_certificate_key ... (z. B. per certbot)

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";
    }

    location ~ ^/api/rooms/[A-Za-z]{4}/events$ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 1h;
    }
}
```

### Aufbau

```
server/index.js    HTTP-Server: statische Dateien, API, Server-Sent Events
server/game.js     Spiellogik (Room), gefilterte Sicht pro Spieler
server/inhalte.js  30 Start-Aussagen und Fantasiefiguren
server/aussagen.js alle eingebauten Aussagen (Start-Aussagen + Erweiterung, 245 Stück)
server/katalog.js  Fragenkatalog: prüfen, bearbeiten, speichern in /data/katalog.json, Excel
server/xlsx.js     .xlsx lesen und schreiben ohne Abhängigkeiten
server/platzhalter.js  Platzhalter NAME (und alte Form ___)
public/            Browser-Client (index.html, app.js)
public/css/        layout.css = Aufbau, theme.css = Farben, Schriften, Deko
test/              Tests (node --test)
```

**Design tauschen:** Der aktuelle Stil „Sprechblasen im Münzhimmel“ (Himmelsverlauf, weiße Karten mit schwarzer Kontur, Tusche-Figuren als Spieler, Münzgold, Bagel Fat One, Archivo und Kalam) steckt komplett in `public/css/theme.css`. Der alte Stil „Spieltisch“ liegt als `theme-spieltisch.css` daneben. Für einen anderen Stil nur diese Datei ersetzen, gegebenenfalls die Schrift-Einbindung in `index.html` und `katalog.html` anpassen.

**API** (für Neugierige): `POST /api/rooms` mit `{name}` eröffnet einen Raum, `POST /api/rooms/:code/join` tritt bei, beides liefert ein Token. `GET /api/rooms/:code/events?token=…` ist der Live-Stream, `POST /api/rooms/:code/action` (Header `Authorization: Bearer <token>`) schickt Aktionen wie `start`, `answer`, `bluff`, `vote`, `skip`, `next`. `POST /api/rooms/:code/resume` prüft ein gespeichertes Token. Katalog: `GET /api/katalog` listet alle Aussagen, `POST /api/katalog` mit `{text, von}` fügt eine hinzu, `PUT /api/katalog/:id` mit `{text}` ändert, `DELETE /api/katalog/:id` löscht, `GET /api/katalog/export.xlsx` lädt die Excel-Datei, `POST /api/katalog/import?modus=ersetzen|ergaenzen` mit der .xlsx als Body spielt sie ein (Passwort im Header `X-Katalog-Passwort`). `GET /healthz` für Healthchecks.

## Stand und Pläne

- [x] Erste Version als Claude-Artifact (einzelne HTML-Seite, Mehrspieler über claude.ai)
- [x] Eigene Server-Version: Node 22 ohne Abhängigkeiten, Server-Sent Events + POST, Spiellogik serverseitig, Reconnect per Token, Docker + docker-compose, Reverse-Proxy-Beispiele (Caddy/nginx). Damit braucht niemand mehr ein Claude-Konto.
- [x] Fragenkatalog: 245 eingebaute Aussagen, alle bearbeitbar unter `/katalog`, Excel-Export und -Import, gespeichert in `/data/katalog.json`
- [ ] Design-Stil auswählen und übernehmen
