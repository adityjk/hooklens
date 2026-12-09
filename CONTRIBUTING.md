# Contributing

Small project, short rules.

```bash
docker compose up -d db
cp .env.example .env
npm ci
npm run db:migrate
npm run dev
```

Before opening a PR:

```bash
npm run lint && npm run typecheck && npm test
```

- Keep the diff minimal; a feature nobody asked for gets rejected.
- New behaviour needs a test. Bug fixes start with a failing one.
- Schema changes go in a new `migrations/00N_*.sql`; never edit an applied file.
