# Running the server on PostgreSQL

The server keeps its data in one SQLite file by default. With `DATABASE_URL` set it uses
PostgreSQL instead, so the live data can be opened and edited from anywhere with a database
viewer such as HeidiSQL, DBeaver or pgAdmin. The desktop app always uses SQLite.

What stays on disk either way: uploaded pictures and videos (`MEDIA_DIR`) and the usage
statistics (`ANALYTICS_DATABASE_PATH`, a small SQLite file of their own). Keep the volume.

## Moving a Railway deployment

1. Take a backup of the SQLite file (it is only read below, never changed).
2. In the project, **Create → Database → PostgreSQL**.
3. In the API service's variables, add:

   | Variable | Value |
   | --- | --- |
   | `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` (the private address: free and not reachable from outside) |
   | `DATABASE_COPY_FROM` | the same path as `DATABASE_PATH`, for example `/data/devdesigner.sqlite` |

4. Deploy. On this first start the server creates the tables, copies everything in one go and
   logs how many rows each table got. If anything goes wrong nothing is written, and removing
   `DATABASE_URL` puts the old database back in use.
5. Open the app and check a few projects. `DATABASE_COPY_FROM` can stay or go: it does nothing
   once PostgreSQL has data.

`DATABASE_PATH` stays set: the media and statistics folders are found next to it. If `DATABASE_URL`
points to an empty database while the SQLite file has projects and `DATABASE_COPY_FROM` is not
set, the server refuses to start rather than show an empty app (`none` starts empty on purpose).

Going back later, with everything written since: stop the server and copy the other way,

```sh
npm run db:copy -- "$DATABASE_URL" /data/back.sqlite    # in the server folder (/app/server on Railway)
```

then remove `DATABASE_URL` and point `DATABASE_PATH` at the new file. The same command copies a
SQLite file to a PostgreSQL address by hand. It only writes to an empty database.

## Connecting HeidiSQL

Railway shows the outside address under the PostgreSQL service → **Connect → Public Network**
(TCP proxy). In HeidiSQL, **New** session:

| Field | Value |
| --- | --- |
| Network type | PostgreSQL (TCP/IP) |
| Library | `libpq-…dll` (the newest in the list) |
| Hostname / IP | host of the public address, for example `….proxy.rlwy.net` |
| Port | the port of the public address (not 5432) |
| User, Password, Database | `PGUSER`, `PGPASSWORD`, `PGDATABASE` of the PostgreSQL service |
| SSL tab | Use SSL |

The tables are in the schema `public`. The public address is open to the whole internet, so the
password is all that protects it. Turn the TCP proxy off when it is not in use, and look around
with an account that cannot change anything:

```sql
CREATE ROLE viewer LOGIN PASSWORD 'a long random password';
GRANT USAGE ON SCHEMA public TO viewer;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO viewer;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO viewer;
```

## Editing data by hand

- Changes to a project's content (tables, columns, elements, slides, sequence diagrams) show up
  at once for everyone who has it open. Triggers on those tables tell the server.
- Changes to accounts, share links and tokens are picked up within half a minute, or at the next
  sign-in or restart.
- Rows belong together: delete a project from `projects` and everything in it goes along.
- There is no undo. A project's version history (in the app) can bring its content back.
- The columns ending in `Json` hold text the app wrote: keep them valid JSON.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | — | `postgres://user:password@host:5432/database`. Empty = SQLite. |
| `DATABASE_SSL` | `false` | `true` = encrypted and checked, `no-verify` = encrypted with any certificate (Railway's public address). |
| `DATABASE_POOL_SIZE` | `10` | Connections kept open. |
| `DATABASE_COPY_FROM` | — | SQLite file to copy on the first start, or `none`. |

Run one server per database: revisions and live editing are kept in its memory. The `/_db` page
only reads SQLite, so it is off with `DATABASE_URL` set.

## For developers

- Entities and queries are written once, for SQLite. `platform/database/postgres.ts` puts them into
  PostgreSQL's words (`?` parameters, quoted camelCase names, dates and file columns).
- PostgreSQL has its own migrations in `platform/database/postgres-migrations`;
  `scripts/generate-migration.ts Name` writes both kinds.
- `npm run test:postgres -w server` runs the whole server suite on a real PostgreSQL that runs
  inside Node (PGlite), so nothing has to be installed.
