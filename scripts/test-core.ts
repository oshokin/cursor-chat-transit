import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

/** Repository root. */
const root = path.resolve(__dirname, '..');
/** Raw CLI arguments after the node script path. */
const args = process.argv.slice(2);
/** Re-run tests when files change. */
const watch = args.includes('--watch');
/** Restrict the run to `*.sqlite.test.ts`. */
const sqliteOnly = args.includes('--sqlite');
/** Restrict the run to tests that do not open SQLite fixtures. */
const unitOnly = args.includes('--unit');

/** Directory names passed after the flags. */
const dirs = args.filter(
  (arg) => arg !== '--watch' && arg !== '--sqlite' && arg !== '--unit',
);

/** Test files collected from the requested directories. */
const files: string[] = [];

/** Recursively collect `*.test.ts` files; Extension Host tests use a different runner. */
function visit(dir: string): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'host') continue;
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) visit(full);
    else if (entry.isFile() && /\.test\.ts$/.test(entry.name)) files.push(full);
  }
}

/** True when the file is an SQLite integration test, not a unit test. */
function isSqliteFile(file: string): boolean {
  return /\.sqlite\.test\.ts$/.test(file);
}

for (const dir of dirs.length ? dirs : ['test']) visit(path.resolve(root, dir));
/** Files that will actually run after `--unit` / `--sqlite` filters. */
let selected = files;

if (sqliteOnly) selected = files.filter(isSqliteFile);
if (unitOnly) selected = files.filter((file) => !isSqliteFile(file));
if (!selected.length) throw new Error('No test files found');

/**
 * Tests inside one file normally run one at a time, so a long SQLite file
 * becomes the whole run. These files use a private temp directory per test,
 * so four may run at once on every OS. Files that patch process-wide hooks
 * stay serial.
 */
/** Parse explicit runner limits before spawning any test processes. */
function concurrency(name: string, fallback: number): number {
  const value = process.env[name];

  if (value === undefined) return fallback;

  if (!/^[1-9]\d*$/.test(value) || Number(value) > 64) {
    throw new Error(`${name} must be an integer between 1 and 64`);
  }

  return Number(value);
}

const sqliteTestConcurrency = concurrency('CCT_TEST_SQLITE_CONCURRENCY', 4);
/** Intra-file parallelism. Serial files are excluded below. */
const parallelSqlite = true;

/** SQLite files whose tests share module-level hooks. */
const serialSqliteFiles = new Set([
  'read-transaction.sqlite.test.ts',
  'transfer.sqlite.test.ts',
]);

/** Load a SQLite test file inside a concurrent suite. */
function concurrentSqliteWrapper(
  dir: string,
  file: string,
  index: number,
): string {
  const wrapper = path.join(dir, `${index}-${path.basename(file)}.mjs`);

  fs.writeFileSync(
    wrapper,
    `import { describe } from 'node:test';
describe(${JSON.stringify(path.basename(file, '.ts'))}, { concurrency: ${sqliteTestConcurrency} }, async () => {
  await import(${JSON.stringify(pathToFileURL(file).href)});
});
`,
  );

  return wrapper;
}

/** Scratch directory for generated suites; absent in watch mode. */
let scratch: string | undefined;
/** Files passed to `node --test`. */
let entrypoints = selected.sort();

if (!watch) {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cct-test-'));

  entrypoints = entrypoints.map((file, index) =>
    parallelSqlite &&
    isSqliteFile(file) &&
    !serialSqliteFiles.has(path.basename(file))
      ? concurrentSqliteWrapper(scratch!, file, index)
      : file,
  );
}

/**
 * Past the CPU count, more workers only pay off while tests await I/O.
 */
const cpuCount = os.availableParallelism();
const minimumParallelWorkers = 8;

const workers = String(
  concurrency(
    'CCT_TEST_FILE_CONCURRENCY',
    Math.max(cpuCount, minimumParallelWorkers),
  ),
);

/** Opt-in runner timing leaves ordinary test output unchanged. */
const timing = process.env.CCT_TEST_TIMING === '1';
const started = performance.now();

if (timing) {
  console.error(
    JSON.stringify({
      event: 'test-run-start',
      workers: Number(workers),
      sqliteTestConcurrency,
      files: selected.length,
      platform: process.platform,
    }),
  );
}

/** node:test process; its exit status is this script's exit status. */
try {
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--test',
      ...(watch
        ? ['--watch']
        : ['--test-concurrency', workers, '--test-force-exit']),
      ...entrypoints,
    ],
    { cwd: root, stdio: 'inherit', shell: false },
  );

  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  if (timing) {
    console.error(
      JSON.stringify({
        event: 'test-run-end',
        durationMs: performance.now() - started,
        exitCode: process.exitCode ?? 0,
      }),
    );
  }

  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
}
