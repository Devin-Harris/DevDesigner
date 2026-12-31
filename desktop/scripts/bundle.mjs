// Bundles the compiled server and MCP server for the desktop app into one file each.
//
// Loading the server from ~2,800 separate files was most of the app's startup time, and those
// files most of its size. What stays outside: native modules (they must be real files on
// disk) and optional packages the desktop app never loads.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';

/** Native modules, installed into stage/node_modules by stage.mjs. */
export const NATIVE = ['better-sqlite3', '@resvg/resvg-js'];

/**
 * Packages the bundled code asks for but runs without: Sentry (never on in the desktop app,
 * see server/src/instrument.ts), NestJS add-ons, other TypeORM drivers and socket.io speed-ups.
 */
const OPTIONAL = [
  /^@sentry\//,
  /^@nestjs\/(microservices|platform-fastify|mongoose|sequelize)(\/|$)/,
  /^@fastify\//,
  /^(cache-manager|class-transformer\/storage|pino-pretty|bufferutil|utf-8-validate|encoding|supports-color)$/,
  /^@google-cloud\/spanner$/,
  /^@sap\/hana-client/,
  /^(hdb-pool|ioredis|mongodb|mssql|mysql|mysql2|oracledb|pg|pg-native|pg-query-stream|redis|sql\.js|sqlite3|typeorm-aurora-data-api-driver|react-native-sqlite-storage)$/,
];

const slashes = (file) => file.replace(/\\/g, '/');

function files(dir, wanted) {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && wanted.test(e.name))
    .map((e) => join(e.parentPath, e.name))
    .sort();
}

/** `schema-files.js` with the globs written out as imports. */
function schemaFiles(serverSrc) {
  const entities = files(serverSrc, /\.entity\.js$/);
  const migrations = files(join(serverSrc, 'platform', 'database', 'migrations'), /^\d+-.*\.js$/);
  if (!entities.length || !migrations.length) throw new Error('No entities or migrations found to bundle.');
  const list = (paths) =>
    `[${paths.map((p) => `...Object.values(require(${JSON.stringify(slashes(p))}))`).join(', ')}].filter((v) => typeof v === 'function')`;
  return {
    code: `exports.ENTITIES = ${list(entities)};\nexports.MIGRATIONS = ${list(migrations)};\nexports.POSTGRES_MIGRATIONS = [];\n`,
    summary: `${entities.length} entity files, ${migrations.length} migrations`,
  };
}

/** Leaves optional packages alone, and fails on anything else that does not resolve. */
const optionalPackages = {
  name: 'optional-packages',
  setup(b) {
    b.onResolve({ filter: /^[@a-z]/i }, (args) =>
      args.kind !== 'entry-point' && OPTIONAL.some((name) => name.test(args.path))
        ? { path: args.path, external: true }
        : undefined,
    );
  },
};

async function bundle(root, entry, outfile, plugins = []) {
  const result = await build({
    // The reported inputs are relative to this. The default is the folder the script was started
    // in, and npm starts it in desktop/.
    absWorkingDir: root,
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node22',
    // TypeORM names migrations and NestJS names providers after their classes.
    keepNames: true,
    legalComments: 'eof',
    metafile: true,
    logLevel: 'warning',
    external: NATIVE,
    plugins: [optionalPackages, ...plugins],
  });
  return Object.keys(result.metafile.inputs);
}

/** Folder of the package a bundled file came from, or null for the app's own code. */
function packageDir(input) {
  const at = input.lastIndexOf('node_modules/');
  if (at < 0) return null;
  const [scope, name] = input.slice(at + 'node_modules/'.length).split('/');
  return input.slice(0, at) + 'node_modules/' + (scope.startsWith('@') ? `${scope}/${name}` : scope);
}

/** The licenses of everything bundled: their own files are not shipped any more. */
function licenses(inputs, root) {
  const dirs = [...new Set(inputs.map(packageDir).filter(Boolean))].sort();
  return dirs
    .map((dir) => {
      const path = join(root, dir);
      const pkg = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'));
      const file = readdirSync(path).find((f) => /^(licen[cs]e|copying)/i.test(f));
      const text = file ? readFileSync(join(path, file), 'utf8').trim() : `License: ${pkg.license ?? 'unknown'}`;
      return `${pkg.name} ${pkg.version}\n\n${text}\n`;
    })
    .join(`\n${'-'.repeat(80)}\n\n`);
}

/** Writes the bundled server, MCP server and their licenses into `stage`. */
export async function bundleServers(root, stage) {
  const serverSrc = join(root, 'server', 'dist', 'src');
  const schema = schemaFiles(serverSrc);
  let replaced = false;
  const serverDir = join(stage, 'server', 'dist', 'src');
  const serverInputs = await bundle(root, join(serverSrc, 'main.js'), join(serverDir, 'server.js'), [
    {
      name: 'schema-files',
      setup(b) {
        b.onLoad({ filter: /[\\/]platform[\\/]database[\\/]schema-files\.js$/ }, (args) => {
          replaced = true;
          return { contents: schema.code, loader: 'js', resolveDir: dirname(args.path) };
        });
      },
    },
  ]);
  if (!replaced) throw new Error('server/src/platform/database/schema-files.ts was not bundled: did it move?');
  // The entry keeps its name (desktop/src/config.ts). V8 keeps the compiled bundle between launches.
  writeFileSync(
    join(serverDir, 'main.js'),
    `const mod = require('node:module');
const cache = process.env.DEVDESIGNER_COMPILE_CACHE;
if (cache && mod.enableCompileCache) {
  mod.enableCompileCache(cache);
  // The shell ends this process with a kill, which would skip writing the cache.
  setTimeout(() => mod.flushCompileCache?.(), 5000).unref();
}
require('./server.js');
`,
  );
  const mcpInputs = await bundle(root, join(root, 'mcp', 'dist', 'index.js'), join(stage, 'mcp', 'dist', 'index.js'));
  mkdirSync(stage, { recursive: true });
  writeFileSync(join(stage, 'THIRD-PARTY-LICENSES.txt'), licenses([...serverInputs, ...mcpInputs], root));
  console.log(`Bundled the server (${serverInputs.length} files; ${schema.summary}) and the MCP server (${mcpInputs.length} files).`);
}

/** The version of `name` that `from` (a package.json path) resolves to. */
export function installedVersion(name, from) {
  const require = createRequire(from);
  for (const dir of require.resolve.paths(name) ?? []) {
    const file = join(dir, name, 'package.json');
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')).version;
  }
  throw new Error(`${name} is not installed (looked from ${from}).`);
}
