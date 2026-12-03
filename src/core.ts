import type {
  ComposerHeader,
  Json,
  UriParts,
  WorkspaceIdentity,
  WorkspaceKind,
} from './types';

/** Normalize a URI-like object into identity components. */
function uriPartsFrom(
  /** URI string or parts. */
  uri: {
    /** Scheme such as `file` or `vscode-remote`. */
    scheme: string;
    /** Host or SSH authority. */
    authority?: string;
    /** Decoded URI path. */
    path: string;
    /** Query string without `?`. */
    query?: string;
    /** Fragment without `#`. */
    fragment?: string;
  },
): UriParts {
  return {
    scheme: uri.scheme,
    authority: uri.authority || '',
    path: uri.path,
    query: uri.query || '',
    fragment: uri.fragment || '',
  };
}

/** Select chats by id. `undefined` means all; `[]` means none. */
export function selectChats(
  chats: ComposerHeader[],
  /** Composer ids to keep. An empty list keeps none. */
  selectedIds?: string[],
): ComposerHeader[] {
  if (selectedIds === undefined) return chats;
  if (!Array.isArray(selectedIds))
    throw new TypeError('selectedIds must be an array');
  const selected = new Set(selectedIds);

  return chats.filter((chat) => selected.has(chat.composerId));
}

/** Stable workspace identity key: kind + scheme/authority/path/query/fragment. */
export function workspaceKey(
  kind: WorkspaceKind,
  /** URI string or parts. */
  uri: UriParts,
): string {
  if (!['folder', 'workspace'].includes(kind))
    throw new TypeError('Invalid workspace kind');

  if (!uri || typeof uri.scheme !== 'string' || typeof uri.path !== 'string') {
    throw new TypeError('Pass a parsed URI, not fsPath');
  }

  return JSON.stringify([
    kind,
    uri.scheme,
    uri.authority || '',
    uri.path,
    uri.query || '',
    uri.fragment || '',
  ]);
}

/** Percent-decode `%XX` runs once, matching vscode.Uri.parse. */
function percentDecodeOnce(
  /** String that may contain `%XX` escapes. */
  value: string,
): string {
  return value.replace(
    /(%[0-9A-Fa-f]{2})+/g,
    (/** Percent-encoded byte sequence. */ seq) => {
      try {
        return decodeURIComponent(seq);
      } catch {
        return seq;
      }
    },
  );
}

/** Parse a URI string; decode authority and path once without lowercasing. */
export function uriFromString(
  /** URI string to parse. */
  value: string,
): UriParts {
  if (typeof value !== 'string' || !value)
    throw new TypeError('Expected URI string');
  const u = new URL(value);

  return {
    scheme: u.protocol.replace(/:$/, ''),
    authority: percentDecodeOnce(u.host || ''),
    path: percentDecodeOnce(u.pathname || ''),
    query: u.search.startsWith('?') ? u.search.slice(1) : u.search || '',
    fragment: u.hash.startsWith('#') ? u.hash.slice(1) : u.hash || '',
  };
}

/** Read workspace identity from Cursor `workspace.json` (`workspace` wins over `folder`). */
export function identityFromWorkspaceJson(
  /** Parsed workspace.json object. */
  meta: unknown,
): WorkspaceIdentity {
  if (!meta || typeof meta !== 'object') {
    throw new Error('Workspace metadata has neither folder nor workspace URI');
  }

  const rec = meta as Record<string, unknown>;

  if (typeof rec.workspace === 'string') {
    return {
      kind: 'workspace',
      uri: uriFromString(rec.workspace),
      sourceUri: rec.workspace,
    };
  }

  if (typeof rec.folder === 'string') {
    return {
      kind: 'folder',
      uri: uriFromString(rec.folder),
      sourceUri: rec.folder,
    };
  }

  throw new Error('Workspace metadata has neither folder nor workspace URI');
}

/** Current host identity: `.code-workspace` file first, else a single folder. */
export function currentIdentity(
  /** Multi-root workspace file, when one is open. */
  workspaceFile?:
    | {
        /** Scheme such as `file` or `vscode-remote`. */
        scheme: string;
        /** Host or SSH authority. */
        authority?: string;
        /** Decoded URI path. */
        path: string;
        /** Query string without `?`. */
        query?: string;
        /** Fragment without `#`. */
        fragment?: string;
      }
    | undefined,
  /** Folders open in the current window. */
  workspaceFolders?:
    | ReadonlyArray<{
        /** URI of one workspace folder. */
        uri: {
          /** Scheme such as `file` or `vscode-remote`. */
          scheme: string;
          /** Host or SSH authority. */
          authority?: string;
          /** Decoded URI path. */
          path: string;
          /** Query string without `?`. */
          query?: string;
          /** Fragment without `#`. */
          fragment?: string;
        };
      }>
    | undefined,
): WorkspaceIdentity | undefined {
  if (workspaceFile) {
    return { kind: 'workspace', uri: uriPartsFrom(workspaceFile) };
  }

  const folders = workspaceFolders || [];

  if (folders.length === 1) {
    return { kind: 'folder', uri: uriPartsFrom(folders[0].uri) };
  }

  return undefined;
}

/** Inclusive/exclusive key bounds for one composer's `bubbleId:<id>:` rows. */
export function bubbleRange(composerId: string): {
  /** Inclusive lower bound for this composer's bubble keys. */
  lower: string;
  /** Exclusive upper bound for this composer's bubble keys. */
  upper: string;
} {
  // IDs are opaque storage-key components, not necessarily UUIDs: Cursor also
  // stores task-<uuid>, task-tool_<id>, drafts and Grok-provided IDs. Permit a
  // conservative ASCII token alphabet without coupling it to ID generators.
  // In particular ':' would let one composer's range include another's keys.
  if (
    typeof composerId !== 'string' ||
    composerId.length === 0 ||
    /[^A-Za-z0-9_-]/.test(composerId)
  ) {
    throw new TypeError(
      'Unsupported composer ID: expected a nonempty ASCII alphanumeric, hyphen or underscore token',
    );
  }

  const lower = `bubbleId:${composerId}:`;

  // Under SQLite's BINARY collation, ';' immediately follows ':'. This is
  // exactly the ':'-terminated prefix range, regardless of the bubble suffix.
  return { lower, upper: `bubbleId:${composerId};` };
}

/** Encode a UTF-8 string as a SQLite text literal without quoting. */
export function sqlText(
  /** UTF-8 string to encode as a SQLite text literal. */
  value: string,
): string {
  if (typeof value !== 'string') throw new TypeError('Expected a string');

  return `CAST(X'${Buffer.from(value, 'utf8').toString('hex')}' AS TEXT)`;
}

/** Rewrite string values at JSON Pointers using `idMap`; never substring-replace text. */
export function rewriteExactPaths(
  /** JSON value whose exact paths are rewritten. */
  value: unknown,
  /** JSON pointers whose string values are rewritten. */
  pointers: string[],
  /** Old id to the replacement id. */
  idMap: Map<string, string>,
): unknown {
  const copy = JSON.parse(JSON.stringify(value)) as Json;

  for (const pointer of pointers) {
    if (!pointer.startsWith('/'))
      throw new TypeError('Expected a JSON Pointer');

    const parts = pointer
      .slice(1)
      .split('/')
      .map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));

    if (
      parts.some((p) => ['__proto__', 'prototype', 'constructor'].includes(p))
    ) {
      throw new TypeError('Forbidden property');
    }

    let parent: unknown = copy;

    for (const part of parts.slice(0, -1)) {
      if (
        parent === null ||
        typeof parent !== 'object' ||
        !Object.hasOwn(parent, part)
      ) {
        parent = undefined;
        break;
      }

      parent = (parent as Record<string, unknown>)[part];
    }

    const last = parts.at(-1);

    if (
      last &&
      parent !== null &&
      typeof parent === 'object' &&
      Object.hasOwn(parent, last)
    ) {
      const rec = parent as Record<string, unknown>;
      const old = rec[last];

      if (typeof old === 'string') {
        const mapped = idMap.get(old);

        if (mapped !== undefined) rec[last] = mapped;
      }
    }
  }

  return copy;
}

/** Rename object keys that appear in `idMap`. */
export function rewriteObjectKeys(
  obj: unknown,
  /** Old id to the replacement id. */
  idMap: Map<string, string>,
): unknown {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const out: Record<string, unknown> = {};

  for (const [key, val] of Object.entries(obj as Record<string, unknown>)) {
    const next = idMap.get(key) ?? key;

    out[next] = val;
  }

  return out;
}

/** Truncate a finite number; otherwise return `fallback`. */
export function finiteInt(
  /** Candidate number. */
  value: unknown,
  /** Value used when the input is not finite. */
  fallback: number | null = null,
): number | null {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);

  if (!Number.isFinite(n)) return fallback;

  return Math.trunc(n);
}
