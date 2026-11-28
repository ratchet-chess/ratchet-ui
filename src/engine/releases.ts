/**
 * The release tags of uci-over-wasi's adapted engines, as its tools/release.ts names them: a folder's first
 * release is tagged with its id, and a revision, a later build of the folder that makes another module, with
 * `<id>-r<N>`, N from 2. A folder id never ends in `-r<N>`, so a tag names its folder by itself.
 */
const REVISION = /^(.+)-r([2-9]|[1-9][0-9]+)$/;

/** the folder id a release tag builds, and its revision: 1 for the id itself */
export function releaseOf(tag: string): { id: string; revision: number } {
  const m = REVISION.exec(tag);
  return m?.[1] && m[2] ? { id: m[1], revision: Number(m[2]) } : { id: tag, revision: 1 };
}

/** each folder id's latest release tag among `tags` */
export function latestTags(tags: readonly string[]): Map<string, string> {
  const best = new Map<string, { tag: string; revision: number }>();
  for (const tag of tags) {
    const { id, revision } = releaseOf(tag);
    const seen = best.get(id);
    if (!seen || revision > seen.revision) best.set(id, { tag, revision });
  }
  return new Map([...best].map(([id, { tag }]) => [id, tag]));
}
