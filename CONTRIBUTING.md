# Contributing

Small project, short rules.

```bash
cp .env.example .env
npm ci
npm run db:dev      # embedded Postgres on :5439 (no Docker needed)
npm run db:migrate
npm run dev
```

The gate is local, and the pre-push hook runs it for you:

```bash
npm run ci          # migrate, lint, typecheck, test, build
```

- Keep the diff minimal; a feature nobody asked for gets rejected.
- New behaviour needs a test. Bug fixes start with a failing one.
- Schema changes go in a new `migrations/00N_*.sql`; never edit an applied file.
