// The tool name of a listed action.
export const toolNameOf = (apiSlug: string): string => `derrick_${apiSlug}`;

// An action with an apiSlug: the only kind that gets a tool.
export type Listed<A> = A & { apiSlug: string };

const isListed = <A extends { apiSlug: string | null }>(
  action: A,
): action is Listed<A> => !!action.apiSlug;

// What a server's dynamic tools become when the actions are listed again (a
// new API key): a tool no longer listed is removed, a listed action without a
// tool yet is added. Kept free of runtime imports so it is unit-tested.
export function planDynamicTools<A extends { apiSlug: string | null }>(
  knownToolNames: Iterable<string>,
  listed: A[],
): {
  remove: string[];
  add: Listed<A>[];
  duplicates: Listed<A>[];
} {
  const known = new Set(knownToolNames);
  const seen = new Set<string>();
  const add: Listed<A>[] = [];
  const duplicates: Listed<A>[] = [];
  for (const action of listed) {
    if (!isListed(action)) continue;
    const toolName = toolNameOf(action.apiSlug);
    if (seen.has(toolName)) {
      duplicates.push(action);
      continue;
    }
    seen.add(toolName);
    if (!known.has(toolName)) add.push(action);
  }
  const remove = [...known].filter((toolName) => !seen.has(toolName));
  return { remove, add, duplicates };
}
