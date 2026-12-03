import type { FamilyGraph } from './chat-family';
import type { ComposerHeader } from './types';

/** Initial visible ID prefix, extended when sibling prefixes collide. */
const CHAT_ID_PREFIX_CHARS = 8;

/** Disambiguate only same-title siblings; never alter stored titles or membership. */
export function chatDisplayLabels(
  headers: readonly ComposerHeader[],
  graph: FamilyGraph,
): Map<string, string> {
  const groups = new Map<string, ComposerHeader[]>();
  const labels = new Map<string, string>();

  for (const header of headers) {
    const node = graph.nodes.get(header.composerId);
    const parent = node?.relation === 'child' ? node.parentComposerId : '';
    const title = header.name || 'Untitled chat';
    const key = JSON.stringify([parent, title]);
    const siblings = groups.get(key) || [];

    siblings.push(header);
    groups.set(key, siblings);
    labels.set(header.composerId, title);
  }

  for (const siblings of groups.values()) {
    if (siblings.length < 2) continue;

    for (const header of siblings) {
      let length = CHAT_ID_PREFIX_CHARS;

      while (
        length < header.composerId.length &&
        siblings.some(
          (other) =>
            other.composerId !== header.composerId &&
            other.composerId.slice(0, length) ===
              header.composerId.slice(0, length),
        )
      )
        length++;

      labels.set(
        header.composerId,
        `${labels.get(header.composerId)} · ${header.composerId.slice(0, length)}`,
      );
    }
  }

  return labels;
}
