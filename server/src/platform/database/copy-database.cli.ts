/**
 * `npm run db:copy -w server -- <from> <to>`
 *
 * Copies an application database to an empty one. Each side is a SQLite file or a
 * postgres:// URL, so it works both ways:
 *   npm run db:copy -w server -- devdesigner.sqlite postgres://user:password@host:5432/db
 *   npm run db:copy -w server -- postgres://user:password@host:5432/db backup.sqlite
 * DATABASE_SSL applies to the URL as it does for the server. Stop the server first: what it
 * writes meanwhile is not copied. Uploaded files are not in the database (MEDIA_DIR).
 */
import 'reflect-metadata';
import { copyDatabase, describeCopy, openDatabase } from './copy-database';

async function main(): Promise<void> {
  const [from, to, ...rest] = process.argv.slice(2);
  if (!from || !to || rest.length) throw new Error('Usage: npm run db:copy -w server -- <from> <to>');
  const source = await openDatabase(from, { write: false });
  const target = await openDatabase(to, { write: true });
  try {
    console.log(describeCopy(await copyDatabase(source, target)));
  } finally {
    await Promise.all([source.destroy(), target.destroy()]);
  }
}

main().catch((err: Error) => {
  console.error(err.message);
  process.exit(1);
});
