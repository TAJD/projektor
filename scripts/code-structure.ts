#!/usr/bin/env -S pnpm tsx
// Prints the measures described in apps/docs/src/content/docs/contributing/code-structure.md
// for the API source: pnpm code-structure

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  averageReach,
  costliestImports,
  downstreamReach,
  readModuleGraph,
} from '../apps/api/src/test/architecture/module-graph.ts';

const ROOT = join(import.meta.dirname, '..');
const SRC = 'apps/api/src/';
const COMMITS = 250;
// A commit touching more files than this is a sweep, and says nothing about which belong together.
const SWEEP = 40;

const graph = readModuleGraph(join(ROOT, SRC));
const reach = downstreamReach(graph);

const log = execFileSync('git', ['log', `-${COMMITS}`, '--format=format:@', '--name-only', '--', SRC], {
  cwd: ROOT,
  encoding: 'utf8',
  maxBuffer: 1e8,
});
const commits = log
  .split('@')
  .map((c) => [...new Set(c.split('\n').map((f) => f.slice(SRC.length)))].filter((f) => graph.has(f)))
  .filter((c) => c.length > 0 && c.length <= SWEEP);

const changes = new Map<string, number>();
const pairs = new Map<string, number>();
for (const files of commits) {
  for (const a of files) {
    changes.set(a, (changes.get(a) ?? 0) + 1);
    for (const b of files) if (a < b) pairs.set(`${a} ${b}`, (pairs.get(`${a} ${b}`) ?? 0) + 1);
  }
}

const files = [...graph.keys()].map((file) => ({
  file,
  lines: readFileSync(join(ROOT, SRC, file), 'utf8').split('\n').length,
  reach: reach.get(file) ?? 0,
  commits: changes.get(file) ?? 0,
}));

function show(title: string, rows: object[]) {
  console.log(`\n${title}`);
  console.table(rows);
}

console.log(`${graph.size} API files. A change to one can affect ${averageReach(graph).toFixed(1)} others on average.`);
console.log(`Commits are counted over the last ${COMMITS} that touched ${SRC}.`);
show(
  'Affect the most files, weighted by how often they change (reach x commits)',
  files.toSorted((a, b) => b.reach * b.commits - a.reach * a.commits).slice(0, 10)
);
show(
  'Largest, weighted by how often they change (lines x commits)',
  files.toSorted((a, b) => b.lines * b.commits - a.lines * a.commits).slice(0, 10)
);
show(
  'Imports that add the most to the average reach',
  costliestImports(graph).map((c) => ({ ...c, reach: Number(c.reach.toFixed(1)) }))
);
show(
  'Change together in at least half the commits of the less-changed file, but neither imports the other',
  [...pairs]
    .map(([key, together]) => {
      const [a, b] = key.split(' ');
      return { a, b, together, share: together / Math.min(changes.get(a) ?? 1, changes.get(b) ?? 1) };
    })
    .filter(
      (p) => p.together >= 5 && p.share >= 0.5 && !graph.get(p.a)?.all.has(p.b) && !graph.get(p.b)?.all.has(p.a)
    )
    .sort((x, y) => y.together * y.share - x.together * x.share)
    .slice(0, 10)
    .map((p) => ({ ...p, share: `${Math.round(p.share * 100)}%` }))
);
