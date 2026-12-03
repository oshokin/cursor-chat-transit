import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDisplayFamily,
  buildFamily,
  directChildren,
  topLevelChats,
} from '../src/chat-family';
import type { ComposerHeader } from '../src/types';
import { chatDisplayLabels } from '../src/chat-display-labels';

test('stale fork root hint does not detach a child or duplicate its row in the tree', () => {
  const headers: ComposerHeader[] = [
    { composerId: 'original', name: 'Same title' },
    { composerId: 'fork', name: 'Same title', subagentComposerIds: ['child'] },
    {
      composerId: 'child',
      name: 'Same title',
      isSubagent: true,
      subagentInfo: {
        parentComposerId: 'fork',
        rootParentConversationId: 'original',
      },
    },
  ];

  const before = structuredClone(headers);
  const graph = buildDisplayFamily(headers);

  assert.deepEqual(
    topLevelChats(headers, graph).map((h) => h.composerId),
    ['original', 'fork'],
  );

  assert.deepEqual(
    directChildren(headers, 'fork', graph).map((h) => h.composerId),
    ['child'],
  );

  assert.equal(graph.nodes.get('child')?.relation, 'child');
  assert.equal(graph.nodes.get('child')?.rootComposerId, 'fork');
  assert.ok(graph.diagnostics.some((d) => d.code === 'contradictory-root'));
  assert.equal(buildFamily(headers).nodes.get('child')?.relation, 'unresolved');
  assert.deepEqual(headers, before);
});

test('display does not use a root hint to conceal a genuinely absent parent', () => {
  const headers: ComposerHeader[] = [
    { composerId: 'root' },
    {
      composerId: 'child',
      subagentInfo: {
        parentComposerId: 'missing',
        rootParentConversationId: 'root',
      },
    },
  ];

  const graph = buildDisplayFamily(headers);

  assert.equal(graph.nodes.get('child')?.relation, 'unresolved');
  assert.ok(graph.diagnostics.some((d) => d.code === 'missing-parent'));
  assert.equal(topLevelChats(headers, graph).length, 2);
});

test('display retains conflicting and cyclic parents as unresolved', () => {
  const graph = buildDisplayFamily([
    { composerId: 'a', subagentInfo: { parentComposerId: 'b' } },
    { composerId: 'b', subagentInfo: { parentComposerId: 'a' } },
    { composerId: 'other', subagentComposerIds: ['a'] },
  ]);

  assert.equal(graph.nodes.get('a')?.relation, 'unresolved');
});

test('independent workspace snapshots preserve same composer ids and titles', () => {
  for (const storageId of ['first', 'second']) {
    const headers: ComposerHeader[] = [
      {
        composerId: 'same-id',
        name: 'Same title',
        workspaceIdentifier: { id: storageId },
      },
      {
        composerId: 'distinct-id',
        name: 'Same title',
        workspaceIdentifier: { id: storageId },
      },
    ];

    assert.equal(topLevelChats(headers, buildDisplayFamily(headers)).length, 2);
  }
});

test('only ambiguous sibling labels gain collision-safe short ids', () => {
  const headers: ComposerHeader[] = [
    { composerId: '12345678-one', name: 'Same' },
    { composerId: '12345678-two', name: 'Same' },
    { composerId: 'unique', name: 'Unique' },
    {
      composerId: 'child',
      name: 'Same',
      subagentInfo: { parentComposerId: 'unique' },
    },
  ];

  const before = structuredClone(headers);
  const labels = chatDisplayLabels(headers, buildDisplayFamily(headers));

  assert.equal(labels.get('12345678-one'), 'Same · 12345678-o');
  assert.equal(labels.get('12345678-two'), 'Same · 12345678-t');
  assert.equal(labels.get('unique'), 'Unique');
  assert.equal(labels.get('child'), 'Same');
  assert.deepEqual(headers, before);
});
