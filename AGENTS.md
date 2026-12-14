<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Docker: nach jeder Änderung neu bauen und starten

Die App läuft lokal über Docker Compose (`spechub-spechub-1`). Das Image enthält den Code zur Build-Zeit (kein Bind-Mount, `next start` im Produktionsmodus), Änderungen im Repository sind daher erst nach einem neuen Build sichtbar.

Nach **jeder** Codeänderung (Quellcode, Prisma-Schema/Migrationen, Skills, Konfiguration, Dockerfile, `package.json`) muss die App neu gebaut und gestartet werden, bevor die Aufgabe als erledigt gilt:

```bash
docker compose up --build -d
```

- Die Daten bleiben im Volume `spechub-data` erhalten; neue Migrationen werden beim Start automatisch per `prisma migrate deploy` angewendet.
- Danach prüfen, dass der Container läuft und die App unter http://127.0.0.1:3000 antwortet (`docker compose ps`, `docker compose logs --tail=50 spechub`). Schlägt der Build oder Start fehl, den Fehler melden und nicht als erledigt darstellen.
