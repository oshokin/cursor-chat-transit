import test from 'node:test';
import assert from 'node:assert/strict';
import {
  selectChats,
  workspaceKey,
  bubbleRange,
  sqlText,
  rewriteExactPaths,
  identityFromWorkspaceJson,
  currentIdentity,
  uriFromString,
} from '../src/core';
import { matchesWorkspace } from '../src/db';

test('undefined = all; [] = none', () => {
  const chats = [{ composerId: 'a' }, { composerId: 'b' }];

  assert.equal(selectChats(chats), chats);
  assert.deepEqual(selectChats(chats, []), []);
  assert.deepEqual(selectChats(chats, ['b']), [chats[1]]);
});

test('workspace identity preserves SSH authority and kind', () => {
  const a = {
    scheme: 'vscode-remote',
    authority: 'ssh-remote+host-a',
    path: '/repo',
  };

  const b = { ...a, authority: 'ssh-remote+host-b' };

  assert.notEqual(workspaceKey('folder', a), workspaceKey('folder', b));
  assert.notEqual(workspaceKey('folder', a), workspaceKey('workspace', a));

  assert.notEqual(
    workspaceKey('folder', a),
    workspaceKey('folder', { ...a, scheme: 'file' }),
  );
});

test('uriFromString percent-decodes the path once', () => {
  assert.equal(
    uriFromString('file:///tmp/my%20project').path,
    '/tmp/my project',
  );

  assert.equal(
    uriFromString('file:///tmp/my%2520project').path,
    '/tmp/my%20project',
  );
});

test('do not decode path twice or lowercase Linux paths', () => {
  const a = { scheme: 'file', authority: '', path: '/repo%20literal' };

  assert.notEqual(
    workspaceKey('folder', a),
    workspaceKey('folder', { ...a, path: '/repo literal' }),
  );

  assert.notEqual(
    workspaceKey('folder', a),
    workspaceKey('folder', { ...a, path: '/Repo%20literal' }),
  );
});

test('prefix bounds include only the selected composer', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const { lower, upper } = bubbleRange(id);

  assert.ok(`${lower}message` >= lower && `${lower}message` < upper);
  assert.throws(() => bubbleRange("a' OR 1=1 --"));

  for (const observed of [
    'empty-state-draft',
    'task-tool_a404505b-10a1-4846-b615-eec50b9c1bc',
    'task-02418ab9-bdf4-4994-919e-8ff161f4559a',
    'task-fe1d2f27-62f1-408a-bf4d-93ac9c3d4604',
  ]) {
    const bounds = bubbleRange(observed);

    assert.equal(bounds.lower, `bubbleId:${observed}:`);
    assert.ok(`${bounds.lower}message` < bounds.upper);
  }
});

test('opaque Grok IDs need not resemble UUIDs', () => {
  for (const id of ['grok_Ab9-Z_42', 'not-a-uuid', 'a', '0', '_', '-']) {
    assert.deepEqual(bubbleRange(id), {
      lower: `bubbleId:${id}:`,
      upper: `bubbleId:${id};`,
    });
  }
});

test('composer tokens reject delimiters, controls and SQL syntax', () => {
  for (const id of [
    '',
    'a:b',
    ':',
    'a;',
    "a'",
    'a"',
    'a b',
    'a\t',
    'a\n',
    'a\r',
    'a\0',
    'a\x1f',
    'a\x7f',
    'a/b',
    'a\\b',
    'a%',
    'a*',
    'a?',
    'а',
    'a\u2028',
    'a\u2029',
    'a\u200b',
    "a'); DROP TABLE cursorDiskKV; --",
    null,
    undefined,
    42,
    {},
    ['abc'],
  ]) {
    assert.throws(() => bubbleRange(id as string), /Unsupported composer ID/);
  }
});

test('binary prefix bounds isolate neighboring opaque composer IDs', () => {
  const ids = ['grok_A', 'grok_A-', 'grok_A_', 'grok_A0', 'grok_a'];

  const keys = ids.flatMap((id) =>
    ['', 'message', 'nested:message', '\0', '😀'].map(
      (suffix) => `bubbleId:${id}:${suffix}`,
    ),
  );

  for (const id of ids) {
    const { lower, upper } = bubbleRange(id);
    const candidates = [...keys, `bubbleId:${id}`, upper, `${upper}message`];

    const actual = candidates.filter(
      (key) =>
        Buffer.compare(Buffer.from(key), Buffer.from(lower)) >= 0 &&
        Buffer.compare(Buffer.from(key), Buffer.from(upper)) < 0,
    );

    assert.deepEqual(
      actual,
      keys.filter((key) => key.startsWith(lower)),
    );
  }
});

test('SQL text preserves apostrophes, NUL and Unicode without executable payload', () => {
  const s = "Олег's\0'); DELETE FROM ItemTable; --";
  const literal = sqlText(s);

  assert.match(literal, /^CAST\(X'[0-9a-f]*' AS TEXT\)$/);
  assert.equal(Buffer.from(literal.split("'")[1], 'hex').toString('utf8'), s);
});

test('exact field rewrite preserves user text and timestamps', () => {
  const obj = {
    composerId: 'old-c',
    bubbleId: 'old-b',
    nextBubbleId: 'old-next',
    text: 'Keep old-c and old-b',
    toolResult: { composerId: 'old-c' },
    createdAt: 7,
  };

  const ids = new Map([
    ['old-c', 'new-c'],
    ['old-b', 'new-b'],
    ['old-next', 'new-next'],
  ]);

  const changed = rewriteExactPaths(
    obj,
    ['/composerId', '/bubbleId', '/nextBubbleId'],
    ids,
  ) as typeof obj;

  assert.equal(changed.composerId, 'new-c');
  assert.equal(changed.nextBubbleId, 'new-next');
  assert.equal(changed.text, obj.text);
  assert.deepEqual(changed.toolResult, obj.toolResult);
  assert.equal(changed.createdAt, 7);
  assert.equal(obj.composerId, 'old-c');
});

test('prototype-like pointers are rejected', () => {
  assert.throws(() => rewriteExactPaths({}, ['/__proto__/x'], new Map()));
});

test('local and remote same path are different workspaces', () => {
  const remote = {
    scheme: 'vscode-remote',
    authority: 'ssh-remote+host-a',
    path: '/home/oshokin/project',
  };

  const local = {
    scheme: 'file',
    authority: '',
    path: '/home/oshokin/project',
  };

  assert.notEqual(
    workspaceKey('folder', remote),
    workspaceKey('folder', local),
  );
});

test('workspace.json workspace field wins over folder', () => {
  const id = identityFromWorkspaceJson({
    workspace: 'file:///home/oshokin/project/team.code-workspace',
    folder: 'file:///home/oshokin/project',
  });

  assert.equal(id.kind, 'workspace');
  assert.equal(id.uri.path, '/home/oshokin/project/team.code-workspace');
});

test('header URI ending in .code-workspace matches workspace kind', () => {
  const identity = {
    kind: 'workspace' as const,
    uri: {
      scheme: 'file',
      authority: '',
      path: '/tmp/team.code-workspace',
      query: '',
      fragment: '',
    },
  };

  assert.equal(
    matchesWorkspace(
      {
        composerId: 'a',
        workspaceIdentifier: {
          id: 'other-storage',
          uri: identity.uri,
        },
      },
      'fixture',
      identity,
    ),
    true,
  );
});

test('same path on a different SSH authority does not match a header', () => {
  const identity = {
    kind: 'folder' as const,
    uri: {
      scheme: 'vscode-remote',
      authority: 'ssh-remote+host-a',
      path: '/repo',
      query: '',
      fragment: '',
    },
  };

  assert.equal(
    matchesWorkspace(
      {
        composerId: 'a',
        workspaceIdentifier: {
          id: 'other',
          uri: { ...identity.uri, authority: 'ssh-remote+host-b' },
        },
      },
      'fixture',
      identity,
    ),
    false,
  );
});

test('workspace.json identity equals a VS Code decoded URI identity', () => {
  const fromFile = identityFromWorkspaceJson({
    folder: 'file:///tmp/my%20project',
  });

  const fromHost = currentIdentity(undefined, [
    { uri: { scheme: 'file', authority: '', path: '/tmp/my project' } },
  ]);

  assert.ok(fromHost);

  assert.equal(
    workspaceKey(fromFile.kind, fromFile.uri),
    workspaceKey(fromHost.kind, fromHost.uri),
  );
});

test('currentIdentity uses workspaceFile before folders', () => {
  const id = currentIdentity(
    { scheme: 'file', authority: '', path: '/ws.code-workspace' },
    [{ uri: { scheme: 'file', authority: '', path: '/folder' } }],
  );

  assert.equal(id?.kind, 'workspace');
  assert.equal(id?.uri.path, '/ws.code-workspace');
});

test('physical storage matching gives an explicit id priority over a reused URI', async () => {
  const { matchesWorkspaceStorage } = await import('../src/db-headers');

  const identity = identityFromWorkspaceJson({
    folder: 'file:///repo/ordermanager',
  });

  const header = {
    composerId: 'chat',
    workspaceIdentifier: { id: 'old', uri: identity.uri },
  };

  assert.equal(matchesWorkspaceStorage(header, 'new', identity), false);
  assert.equal(matchesWorkspaceStorage(header, 'old', identity), true);

  assert.equal(
    matchesWorkspaceStorage(
      { ...header, workspaceIdentifier: { uri: identity.uri } },
      'new',
      identity,
    ),
    true,
  );

  assert.equal(
    matchesWorkspaceStorage({ composerId: 'unbound' }, 'new', identity),
    false,
  );
});
