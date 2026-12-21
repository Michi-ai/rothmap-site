# rothmap.ai

Persönliche Website von Michael Roth: KI und Adaption, Next Rothmap.

- `site/` ist die Website (statisches HTML, selbst gehostete Schriften, keine Cookies, kein Tracking).
- `Caddyfile` liefert sie mit automatischem HTTPS aus und leitet www auf rothmap.ai um.
- `docker-compose.yaml` läuft als Docker-Projekt auf dem Hostinger-VPS und lädt beim Start den Stand von `master`.

Änderung veröffentlichen: nach `master` pushen und das Docker-Projekt `rothmap-site` auf dem VPS neu starten.
