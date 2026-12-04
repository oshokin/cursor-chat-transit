import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

/** Invalid limits fail before launching any test child processes. */
test('test runner rejects malformed and excessive concurrency', () => {
  for (const name of [
    'CCT_TEST_FILE_CONCURRENCY',
    'CCT_TEST_SQLITE_CONCURRENCY',
  ]) {
    for (const value of ['0', '-1', '1.5', 'Infinity', '65', '', '2junk']) {
      const result = spawnSync(
        process.execPath,
        ['--import', 'tsx', 'scripts/test-core.ts', '--unit', 'test'],
        {
          cwd: path.resolve(__dirname, '..'),
          env: { ...process.env, [name]: value },
          encoding: 'utf8',
          timeout: 20_000,
        },
      );

      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);

      assert.match(
        result.stderr,
        new RegExp(`${name} must be an integer between 1 and 64`),
      );

      assert.doesNotMatch(result.stdout, /TAP version/);
    }
  }
});
