// The rules for publishing a release without the manual approval (PROJ-1047).
// scripts/release-approval.ts supplies the sources. Anything that throws fails its rule.

import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { gunzipSync } from 'node:zlib';
import type { Advisory } from './security-release-lib.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_AGE_DAYS = 3;
const REGISTRY = 'https://registry.npmjs.org/';
const RELEASE_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;

export interface Change {
  path: string;
  status: string;
  oldMode: string;
  newMode: string;
}

export interface Packument {
  time?: Record<string, string>;
  versions?: Record<
    string,
    {
      dist?: { integrity?: string; tarball?: string };
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
      peerDependenciesMeta?: Record<string, unknown>;
      bundleDependencies?: string[] | boolean;
      bundledDependencies?: string[] | boolean;
    }
  >;
}

export interface Sources {
  event: string;
  refType: string;
  tag: string;
  now: Date;
  tags(): string[];
  onMain(ref: string): boolean;
  commit(ref: string): string;
  releaseDeployments(tag: string): Promise<{ sha: string; succeeded: boolean }[]>;
  published(tag: string): Promise<boolean>;
  autoDeployments(): Promise<{ created_at?: string }[]>;
  changes(from: string, to: string): Change[];
  show(ref: string, path: string): string;
  audit(ref: string): Advisory[];
  packument(name: string): Promise<Packument>;
  tarball(url: string): Promise<Buffer>;
}

export interface Rule {
  name: string;
  pass: boolean;
  reason: string;
}

const list = (items: string[]) =>
  items.slice(0, 8).join('; ') + (items.length > 8 ? `; and ${items.length - 8} more` : '');

// ---- pnpm-lock.yaml ----

export type Yaml = string | Yaml[] | { [key: string]: Yaml };
type YamlMap = { [key: string]: Yaml };

const newMap = (): YamlMap => Object.create(null);

/** Splits the inside of a flow collection at the commas outside quotes. */
function splitFlow(text: string) {
  const found = text.match(/('(?:[^']|'')*'|"[^"\\]*"|[^,'"])+/g) ?? [];
  // An unbalanced quote would otherwise be dropped silently.
  if (found.join(',') !== text) throw new Error(`unsupported YAML: ${text}`);
  return found;
}

function scalar(text: string): string {
  const t = text.trim();
  if (/^'(?:[^']|'')*'$/.test(t)) return t.slice(1, -1).replaceAll("''", "'");
  if (/^"[^"\\]*"$/.test(t)) return t.slice(1, -1);
  if (/^[&*!|>'"{}[\]%`#?:,@]/.test(t) || t.includes(' #')) throw new Error(`unsupported YAML: ${t}`);
  return t;
}

function entry(text: string): [key: string, rest: string] {
  const match = /^('(?:[^']|'')*'|"[^"\\]*"|[^'"].*?):(?: +(.*))?$/.exec(text);
  if (!match || match[1] === '<<') throw new Error(`unsupported YAML: ${text}`);
  return [scalar(match[1]), match[2] ?? ''];
}

function put(map: YamlMap, key: string, value: Yaml) {
  if (key in map) throw new Error(`duplicate YAML key: ${key}`);
  map[key] = value;
}

function value(text: string): Yaml {
  if (text.startsWith('[') && text.endsWith(']')) return splitFlow(text.slice(1, -1)).map(scalar);
  if (!text.startsWith('{') || !text.endsWith('}')) return scalar(text);
  const map = newMap();
  for (const part of splitFlow(text.slice(1, -1))) {
    const [key, rest] = entry(part.trim());
    put(map, key, scalar(rest));
  }
  return map;
}

/** Reads the subset of YAML pnpm writes, and throws on anything else. */
export function readLockfile(text: string): YamlMap {
  const unix = text.replaceAll('\r\n', '\n');
  // pnpm's parser breaks lines at a lone CR, and trim() drops more than it treats as space.
  if (/[^\x20-\x7e\n]/.test(unix)) throw new Error('unsupported character in the lockfile');
  const lines = unix.split('\n').filter((line) => line.trim());
  let at = 0;
  const indentOf = (line: string) => line.length - line.trimStart().length;
  function block(indent: number): Yaml {
    if (lines[at].trimStart().startsWith('- ')) {
      const items: Yaml[] = [];
      while (at < lines.length && indentOf(lines[at]) === indent) {
        const item = lines[at++].trimStart();
        if (!item.startsWith('- ')) throw new Error(`unsupported YAML: ${item}`);
        items.push(scalar(item.slice(2)));
      }
      return items;
    }
    const map = newMap();
    while (at < lines.length && indentOf(lines[at]) >= indent) {
      const line = lines[at++];
      if (indentOf(line) !== indent) {
        throw new Error(`unsupported YAML indentation: ${line}`);
      }
      const [key, rest] = entry(line.trim());
      if (rest) put(map, key, value(rest));
      else if (at < lines.length && indentOf(lines[at]) > indent) {
        put(map, key, block(indentOf(lines[at])));
      } else put(map, key, newMap());
    }
    return map;
  }
  const root = lines.length > 0 ? block(0) : newMap();
  if (at !== lines.length || !isMap(root) || !isMap(root.importers) || !isMap(root.packages)) {
    throw new Error('not a pnpm lockfile');
  }
  return root;
}

const isMap = (v: unknown): v is YamlMap =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

// ---- package.json and changed files ----

const COMPARATOR = /^(\^|~|>=?|<=?|=)?v?\d+(\.(\d+|x|\*)){0,2}(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
const ALIAS = /^(npm:(?:@[^@/]+\/)?[^@/]+@)(.*)$/;

const isRange = (range: string) => {
  const parts = range.trim().split(/\s*\|\|\s*|\s+-\s+|\s+/);
  return parts.every((part) => COMPARATOR.test(part) || part === '*');
};

/** A version value with its numbers hidden. Anything that is not a version stays as it is. */
function mask(spec: unknown) {
  if (typeof spec !== 'string') return spec;
  const alias = ALIAS.exec(spec);
  if (!isRange(alias ? alias[2] : spec)) return spec;
  return alias ? `${alias[1]}*` : '*';
}

const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
];

/** The fields of a package.json that differ by more than version numbers. */
export function manifestChanges(before: string, after: string): string[] {
  const [a, b] = [JSON.parse(before), JSON.parse(after)];
  const changed: string[] = [];
  const [from, to] = [a.pnpm?.overrides ?? {}, b.pnpm?.overrides ?? {}];
  for (const [name, spec] of Object.entries(to)) {
    // A new override may name a range only: an alias would swap one package for another.
    const was = from[name] === undefined ? '*' : mask(from[name]);
    if (spec !== from[name] && (mask(spec) === spec || mask(spec) !== was)) {
      changed.push(`pnpm.overrides["${name}"]`);
    }
  }
  for (const pkg of [a, b]) {
    delete pkg.engines;
    if (pkg.pnpm) {
      delete pkg.pnpm.overrides;
      if (Object.keys(pkg.pnpm).length === 0) delete pkg.pnpm;
    }
    if (typeof pkg.version === 'string') pkg.version = mask(pkg.version);
    for (const field of DEPENDENCY_FIELDS) {
      for (const name of Object.keys(pkg[field] ?? {})) pkg[field][name] = mask(pkg[field][name]);
    }
  }
  // Compared as text: the order of `exports` conditions changes what a build resolves.
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) changed.push(key);
  }
  return changed;
}

const UNSHIPPED = [
  /^apps\/docs\//,
  /^docs\/images\//,
  /^[^/]+\.md$/,
  /^apps\/web\/e2e\//,
  /^apps\/(api|web)\/src\/test\//,
  /^packages\/db\/src\/test\//,
  /^apps\/web\/src\/(?!pages\/).*\.test\.tsx?$/,
  // Deploys the docs site only. The other workflows gate, tag, merge or publish releases.
  /^\.github\/workflows\/docs\.yml$/,
];
// pnpm acts on these even beside docs or tests.
const INSTALL_HOOKS = /(^|\/)(binding\.gyp|\.npmrc|\.pnpmfile\.c?js)$/;
const REGULAR = /^(000000|100644|100755)$/;
const LOCKFILE_DEPENDENCY_SECTIONS = ['importers', 'packages', 'snapshots', 'overrides'];

function changeProblem(change: Change, read: (path: string) => [string, string]): string[] {
  const { path, status, oldMode, newMode } = change;
  if (!REGULAR.test(oldMode) || !REGULAR.test(newMode)) return [`${path} is not a regular file`];
  if (path === 'pnpm-lock.yaml' || /(^|\/)package\.json$/.test(path)) {
    if (status !== 'M') return [`${path} was added or removed`];
    const [before, after] = read(path);
    if (path !== 'pnpm-lock.yaml') {
      return manifestChanges(before, after).map((field) => `${path} changes ${field}`);
    }
    const [a, b] = [readLockfile(before), readLockfile(after)];
    return [...new Set([...Object.keys(a), ...Object.keys(b)])]
      .filter((key) => !LOCKFILE_DEPENDENCY_SECTIONS.includes(key))
      .filter((key) => !isDeepStrictEqual(a[key], b[key]))
      .map((key) => `${path} changes ${key}`);
  }
  if (!INSTALL_HOOKS.test(path) && UNSHIPPED.some((pattern) => pattern.test(path))) return [];
  return [`${path} is not on the allow list`];
}

// ---- the dependency graph ----

const RANGE_PART = /^(\^|~|>=|<=|>|<|=)?v?(\d+|[x*])(?:\.(\d+|[x*]))?(?:\.(\d+|[x*]))?(-[0-9A-Za-z.-]+)?$/;

type Triple = number[];
const order = (a: Triple, b: Triple) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const triple = (version: string) => version.split(/[.+-]/, 3).map(Number);

/** The test one comparator puts on a release, or undefined if it is not understood. */
function comparator(text: string): ((v: Triple) => boolean) | undefined {
  const match = RANGE_PART.exec(text);
  if (!match) return undefined;
  const [, op = '', ...rest] = match;
  const prerelease = rest[3];
  const given: number[] = [];
  for (const part of rest.slice(0, 3)) {
    if (part === undefined || !/^\d+$/.test(part)) break;
    given.push(Number(part));
  }
  if (given.length === 0) return () => op !== '<' && op !== '>';
  const floor = [0, 1, 2].map((i) => given[i] ?? 0);
  // The first version past everything that starts with floor[0..i].
  const next = (i: number) => floor.map((n, j) => (j < i ? n : j === i ? n + 1 : 0));
  const whole = given.length === 3;
  // A release sorts above its own prereleases.
  const above = (v: Triple) => (prerelease ? order(v, floor) >= 0 : order(v, floor) > 0);
  const below = (v: Triple) => order(v, floor) < 0;
  const past = next(given.length - 1);
  const under = (end: Triple) => (v: Triple) => order(v, floor) >= 0 && order(v, end) < 0;
  if (op === '>=') return (v) => order(v, floor) >= 0;
  if (op === '<') return below;
  if (op === '>') return whole ? above : (v) => order(v, past) >= 0;
  if (op === '<=') {
    if (!whole) return (v) => order(v, past) < 0;
    return prerelease ? below : (v) => order(v, floor) <= 0;
  }
  if (op === '~') return under(next(Math.min(given.length - 1, 1)));
  if (op === '^') {
    const first = floor.findIndex((n) => n !== 0);
    return under(next(first < 0 || first >= given.length ? given.length - 1 : first));
  }
  if (!whole) return under(past);
  return (v) => !prerelease && order(v, floor) === 0;
}

/** Whether a version is in an npm range. Refuses whatever it does not understand. */
export function satisfies(version: string, range: string): boolean {
  // A prerelease matches only when asked for by name.
  if (version.includes('-')) return range.replace(/^(\^|~|>=|=)?v?/, '') === version;
  const alternatives = range.split('||').map((alternative) => {
    const text = alternative
      .trim()
      .replace(/^(\S+)\s+-\s+(\S+)$/, '>=$1 <=$2')
      .replace(/(\^|~|>=|<=|>|<|=)\s+/g, '$1');
    return (text || '*').split(/\s+/).map(comparator);
  });
  if (alternatives.some((tests) => tests.some((t) => !t))) return false;
  const v = triple(version);
  return alternatives.some((tests) => tests.every((t) => t?.(v)));
}

const PACKAGE_FIELDS = [
  'resolution',
  'engines',
  'cpu',
  'os',
  'libc',
  'deprecated',
  'hasBin',
  'peerDependencies',
  'peerDependenciesMeta',
  'bundledDependencies',
];
const SNAPSHOT_FIELDS = ['dependencies', 'optionalDependencies', 'transitivePeerDependencies', 'optional'];
const IMPORTER_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies'];
const SNAPSHOT_KEY = /^([^()]+)(\(.+\))?$/;

interface Reference {
  /** The importer's path, or the name of the package that depends. */
  from: string;
  name: string;
  value: string;
}

const referenceId = ({ from, name, value }: Reference) =>
  `${from} ${name} ${value.replace(/\(.*$/, '')}`;

const snapshotReferences = (key: string, snapshot: YamlMap): Reference[] =>
  ['dependencies', 'optionalDependencies'].flatMap((field) =>
    Object.entries((snapshot[field] ?? {}) as Record<string, string>).map(([name, value]) => ({
      from: splitKey(key.replace(/\(.*$/, '')).name,
      name,
      value,
    })),
  );

const importerReferences = (lock: YamlMap) =>
  Object.entries(lock.importers as Record<string, YamlMap>).flatMap(([path, importer]) =>
    Object.entries(importer).flatMap(([field, deps]) =>
      Object.entries(deps as Record<string, { specifier: string; version: string }>).map(
        ([name, dep]) => ({ from: path, field, name, value: dep.version, specifier: dep.specifier }),
      ),
    ),
  );

/**
 * pnpm installs what the importers and snapshots name, so every entry and reference has to
 * agree with packages, package.json and the registry's own record of who depends on what.
 */
async function graphProblems(
  before: YamlMap,
  after: YamlMap,
  sources: Sources,
  head: string,
  packument: (name: string) => Promise<Packument>,
) {
  const problems: string[] = [];
  const packages = after.packages as YamlMap;
  const snapshots = (after.snapshots ?? {}) as Record<string, YamlMap>;
  const unknown = (entry: Yaml, allowed: string[], where: string) => {
    if (!isMap(entry)) return problems.push(`${where} is not a map`);
    for (const key of Object.keys(entry)) {
      if (!allowed.includes(key)) problems.push(`${where} has ${key}`);
    }
  };

  const snapshotted = new Set<string>();
  for (const [key, snapshot] of Object.entries(snapshots)) {
    const base = SNAPSHOT_KEY.exec(key)?.[1] ?? key;
    snapshotted.add(base);
    if (!(base in packages)) problems.push(`${key} is in snapshots and not in packages`);
    unknown(snapshot, SNAPSHOT_FIELDS, key);
  }
  for (const [key, entry] of Object.entries(packages)) {
    if (!snapshotted.has(key)) problems.push(`${key} is in packages and not in snapshots`);
    unknown(entry, PACKAGE_FIELDS, key);
  }
  for (const [path, importer] of Object.entries(after.importers as YamlMap)) {
    unknown(importer, IMPORTER_FIELDS, path);
  }
  if (problems.length > 0) return problems;

  // The same references in the last release, which may keep an alias or a link.
  const known = new Set(
    [
      ...importerReferences(before),
      ...Object.entries((before.snapshots ?? {}) as Record<string, YamlMap>).flatMap(([k, s]) =>
        snapshotReferences(k, s),
      ),
    ].map(referenceId),
  );

  /** The version a reference resolves to, after checking that it leads somewhere it may. */
  function target(reference: Reference): string | undefined {
    const { from, name, value } = reference;
    const where = `${from} ${name}`;
    if (/^(link|file):/.test(value)) {
      if (!known.has(referenceId(reference))) problems.push(`${where} now points at ${value}`);
      return undefined;
    }
    const key = /^\d/.test(value) ? `${name}@${value}` : value;
    if (!(key in snapshots)) {
      problems.push(`${where} points at ${value}, which is not in the lockfile`);
      return undefined;
    }
    const found = splitKey(key.replace(/\(.*$/, ''));
    if (found.name !== name && !known.has(referenceId(reference))) {
      problems.push(`${where} points at ${value}, another package than the last release`);
      return undefined;
    }
    return found.version;
  }

  const overrides: Record<string, string> =
    JSON.parse(sources.show(head, 'package.json')).pnpm?.overrides ?? {};
  const manifests = new Map<string, Record<string, Record<string, string> | undefined>>();
  for (const reference of importerReferences(after)) {
    const { from, field, name, specifier } = reference;
    const version = target(reference);
    let manifest = manifests.get(from);
    if (!manifest) {
      const path = from === '.' ? 'package.json' : `${from}/package.json`;
      manifests.set(from, (manifest = JSON.parse(sources.show(head, path))));
    }
    const asked = overrides[name] ?? manifest?.[field]?.[name];
    if (specifier !== asked) {
      problems.push(`${from} ${name} is locked for ${specifier}, and package.json asks for ${asked}`);
    } else if (version && !satisfies(version, ALIAS.exec(specifier)?.[2] ?? specifier)) {
      problems.push(`${from} ${name}: ${version} does not satisfy ${specifier}`);
    }
  }

  const old = (before.snapshots ?? {}) as Record<string, YamlMap>;
  const published = new Map<string, Set<string>>();
  for (const [key, snapshot] of Object.entries(old)) {
    const base = key.replace(/\(.*$/, '');
    published.set(base, new Set(snapshotReferences(key, snapshot).map(referenceId)));
  }
  await inParallel(Object.keys(snapshots), 8, async (key) => {
    const snapshot = snapshots[key];
    const references = snapshotReferences(key, snapshot);
    const resolved = references.map((r) => ({ ...r, version: target(r) }));
    if (key in old && isDeepStrictEqual(old[key], snapshot)) return;
    // What is new or rewired must match the dependencies the package was published with.
    // The same version of a package has the same manifest, so its old references stand.
    const base = key.replace(/\(.*$/, '');
    const before = published.get(base);
    const changed = before ? resolved.filter((r) => !before.has(referenceId(r))) : resolved;
    if (before && changed.length === 0 && references.length >= before.size) return;
    try {
      const { name, version } = splitKey(base);
      const record = (await packument(name)).versions?.[version];
      const integrity = ((packages[`${name}@${version}`] as YamlMap).resolution as YamlMap)?.integrity;
      if (!record || record.dist?.integrity !== integrity) {
        throw new Error('the registry record does not match the lockfile');
      }
      // Peers may legitimately be unmet, so only their name is checked.
      const peers = Object.keys({ ...record.peerDependenciesMeta, ...record.peerDependencies });
      const declared: Record<string, string> = {
        ...Object.fromEntries(peers.map((n) => [n, '*'])),
        ...record.dependencies,
        ...record.optionalDependencies,
      };
      for (const reference of changed) {
        const range = declared[reference.name];
        if (range === undefined) throw new Error(`does not declare ${reference.name}`);
        const override = overrides[`${name}>${reference.name}`] ?? overrides[reference.name];
        const wanted = override ?? range;
        const { version: got, value } = reference;
        if (!got) continue;
        const alias = ALIAS.exec(wanted);
        if (alias && !value.startsWith(alias[1].slice('npm:'.length))) {
          throw new Error(`${reference.name} should be ${wanted}`);
        }
        if (wanted !== '*' && !satisfies(got, alias?.[2] ?? wanted)) {
          throw new Error(`${reference.name}: ${got} does not satisfy ${wanted}`);
        }
      }
      const has = new Set(references.map((r) => r.name));
      const bundled = [record.bundleDependencies, record.bundledDependencies];
      const lost = Object.keys(record.dependencies ?? {}).filter(
        (n) => !has.has(n) && !bundled.some((b) => b === true || (Array.isArray(b) && b.includes(n))),
      );
      if (lost.length > 0) throw new Error(`lacks ${lost.join(', ')}`);
    } catch (err) {
      problems.push(`${key}: ${(err as Error).message}`);
    }
  });
  return problems;
}

// ---- new package versions ----

const NAME = /^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/i;
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

/** The versions that may replace each other: one major, or one minor below 1.0. */
const line = (version: string) => {
  const [major, minor] = version.split('.');
  return major === '0' ? `0.${minor}` : major;
};

const splitKey = (key: string) => {
  const at = key.indexOf('@', 1);
  return { name: key.slice(0, at), version: key.slice(at + 1) };
};

/** The files of a gzipped npm tarball, without the top directory. */
export function tarFiles(gzipped: Buffer): Map<string, Buffer> {
  const tar = gunzipSync(gzipped);
  const files = new Map<string, Buffer>();
  const text = (from: number, length: number) =>
    tar.toString('utf8', from, from + length).split('\0')[0];
  let longName: string | undefined;
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0; ) {
    const size = Number.parseInt(text(at + 124, 12).trim(), 8);
    const type = String.fromCharCode(tar[at + 156]);
    if (!Number.isInteger(size) || at + 512 + size > tar.length) throw new Error('unreadable tarball');
    const body = tar.subarray(at + 512, at + 512 + size);
    const prefix = text(at + 257, 5) === 'ustar' ? text(at + 345, 155) : '';
    if (type === 'L') longName = body.toString('utf8').split('\0')[0];
    else if (type === 'x') {
      const records = body.toString('utf8');
      if (/^\d+ size=/m.test(records)) throw new Error('unreadable tarball');
      longName = /^\d+ path=(.*)$/m.exec(records)?.[1] ?? longName;
    } else if (type !== 'g') {
      const name = longName ?? (prefix ? `${prefix}/` : '') + text(at, 100);
      files.set(name.replace(/^(\.\/)?[^/]*\//, ''), body);
      longName = undefined;
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

export function hasInstallScript(files: Map<string, Buffer>): boolean {
  const manifest = files.get('package.json');
  if (!manifest) throw new Error('tarball has no package.json');
  const { scripts = {} } = JSON.parse(manifest.toString('utf8'));
  return Boolean(scripts.preinstall || scripts.install || scripts.postinstall || files.has('binding.gyp'));
}

async function inParallel<T>(items: T[], limit: number, run: (item: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: limit }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await run(item);
    }),
  );
}

export async function checkPackages(
  before: YamlMap,
  after: YamlMap,
  sources: Sources,
  head: string,
) {
  const [old, next] = [before.packages as YamlMap, after.packages as YamlMap];
  const resolution = (packages: YamlMap, key: string) => (packages[key] as YamlMap)?.resolution;
  const oldVersions = new Map<string, string[]>();
  for (const key of Object.keys(old)) {
    const { name, version } = splitKey(key);
    oldVersions.set(name, [...(oldVersions.get(name) ?? []), version]);
  }

  const packuments = new Map<string, Promise<Packument>>();
  const packument = (name: string) => {
    let found = packuments.get(name);
    if (!found) packuments.set(name, (found = sources.packument(name)));
    return found;
  };

  const problems = await graphProblems(before, after, sources, head, packument);

  /** Checks the registry's record of a version and reads its tarball. */
  async function published(name: string, version: string, integrity: Yaml | undefined) {
    const { time, versions } = await packument(name);
    const dist = versions?.[version]?.dist;
    if (!dist?.tarball?.startsWith(REGISTRY) || !dist.integrity) {
      throw new Error('not in the npm registry');
    }
    if (dist.integrity !== integrity) throw new Error('integrity differs from the registry');
    const age = (sources.now.getTime() - Date.parse(time?.[version] ?? '')) / DAY_MS;
    if (Number.isNaN(age)) throw new Error('no publication date in the registry');
    const tarball = await sources.tarball(dist.tarball);
    const digest = `sha512-${createHash('sha512').update(tarball).digest('base64')}`;
    if (digest !== integrity) throw new Error('downloaded tarball does not match its integrity');
    return { age, script: hasInstallScript(tarFiles(tarball)) };
  }

  const added = Object.keys(next).filter(
    (key) => !(key in old) || !isDeepStrictEqual(resolution(old, key), resolution(next, key)),
  );

  await inParallel(added, 8, async (key) => {
    try {
      const { name, version } = splitKey(key);
      if (!NAME.test(name) || !VERSION.test(version)) throw new Error('not from the npm registry');
      const source = resolution(next, key);
      if (!isMap(source) || Object.keys(source).join() !== 'integrity') {
        throw new Error('not from the npm registry');
      }
      if (!String(source.integrity).startsWith('sha512-')) throw new Error('no sha512 integrity');
      const had = oldVersions.get(name);
      if (!had) throw new Error('package was not in the last release');
      const same = had.filter((v) => line(v) === line(version));
      if (same.length === 0) throw new Error(`major change from ${had.join(', ')}`);
      const newer = same.filter((v) => order(triple(version), triple(v)) <= 0);
      if (newer.length > 0) throw new Error(`not higher than ${newer.join(', ')}`);
      const now = await published(name, version, source.integrity);
      if (now.age < MIN_AGE_DAYS) {
        throw new Error(`published ${now.age.toFixed(1)} days ago, under ${MIN_AGE_DAYS}`);
      }
      if (!now.script) return;
      for (const v of same) {
        const was = resolution(old, `${name}@${v}`) as YamlMap | undefined;
        if ((await published(name, v, was?.integrity)).script) return;
      }
      throw new Error('adds an install script');
    } catch (err) {
      problems.push(`${key}: ${(err as Error).message}`);
    }
  });
  return { added: added.length, problems: problems.sort() };
}

// ---- the four rules ----

const parts = (tag: string) => (RELEASE_TAG.exec(tag) as RegExpExecArray).slice(1).map(Number);
const compare = (a: string, b: string) => {
  const [x, y] = [parts(a), parts(b)];
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

export function releaseBelow(tag: string, tags: string[]): string {
  if (!RELEASE_TAG.test(tag)) throw new Error(`${tag || 'no tag'} is not a vX.Y.Z tag`);
  const last = tags.filter((t) => RELEASE_TAG.test(t) && compare(t, tag) < 0).sort(compare).at(-1);
  if (!last) throw new Error(`no release tag below ${tag}`);
  return last;
}

export async function decide(sources: Sources): Promise<{ auto: boolean; rules: Rule[] }> {
  const { tag, now } = sources;
  const head = `refs/tags/${tag}`;
  const lastRelease = () => releaseBelow(tag, sources.tags());
  const lockfile = (ref: string) => readLockfile(sources.show(ref, 'pnpm-lock.yaml'));

  async function rule(name: string, check: () => Promise<string> | string): Promise<Rule> {
    try {
      return { name, pass: true, reason: await check() };
    } catch (err) {
      return { name, pass: false, reason: (err as Error).message };
    }
  }

  const rules = [
    await rule('1. A tagged patch release, the first automatic one in 24 hours', async () => {
      if (sources.event !== 'push' || sources.refType !== 'tag') {
        throw new Error('not started by a tag push');
      }
      if (!sources.onMain(head)) throw new Error(`${tag} is not on main`);
      const last = lastRelease();
      const [major, minor, patch] = parts(last);
      if (tag !== `v${major}.${minor}.${patch + 1}`) {
        throw new Error(`${tag} is not the next patch after ${last}`);
      }
      if (!(await sources.published(last))) {
        throw new Error(`${last} was tagged but never published, so its changes are unreviewed`);
      }
      // The tag may have moved since: compare with what GitHub recorded when it was released.
      const released = (await sources.releaseDeployments(last)).filter((d) => d.succeeded);
      if (released.length === 0) throw new Error(`no successful release deployment of ${last}`);
      const commit = sources.commit(`refs/tags/${last}`);
      if (released.some((d) => d.sha !== commit)) {
        throw new Error(`${last} has moved since it was published`);
      }
      for (const { created_at } of await sources.autoDeployments()) {
        const age = now.getTime() - Date.parse(created_at ?? '');
        if (!(age >= DAY_MS)) {
          throw new Error(`another automatic release was started at ${created_at ?? 'an unknown time'}`);
        }
      }
      return `${tag} is the next patch after ${last}`;
    }),

    await rule('2. Only dependency versions, docs, tests and workflows changed', () => {
      const last = lastRelease();
      const read = (path: string): [string, string] => [
        sources.show(`refs/tags/${last}`, path),
        sources.show(head, path),
      ];
      const changes = sources.changes(`refs/tags/${last}`, head);
      if (changes.length === 0) throw new Error(`no changed files since ${last}: nothing to check`);
      const problems = changes.flatMap((change) => changeProblem(change, read));
      if (problems.length > 0) throw new Error(list(problems));
      return `${changes.length} changed files, all allowed`;
    }),

    await rule('3. Fixes a high or critical advisory and adds none', () => {
      const last = lastRelease();
      const [was, is] = [sources.audit(`refs/tags/${last}`), sources.audit(head)];
      const name = (a: Advisory) => `${a.id} (${a.module}, ${a.severity})`;
      const without = (from: Advisory[], other: Advisory[]) => [
        ...new Set(from.filter((a) => !other.some((b) => b.id === a.id)).map(name)),
      ];
      const [fixed, added] = [without(was, is), without(is, was)];
      if (added.length > 0) throw new Error(`new since ${last}: ${list(added)}`);
      if (fixed.length === 0) throw new Error(`no high or critical advisory fixed since ${last}`);
      return `fixes ${list(fixed)}`;
    }),

    await rule('4. Every new package version is safe to take', async () => {
      const last = lastRelease();
      const { added, problems } = await checkPackages(
        lockfile(`refs/tags/${last}`),
        lockfile(head),
        sources,
        head,
      );
      if (problems.length > 0) throw new Error(list(problems));
      return `new versions checked: ${added}`;
    }),
  ];
  return { auto: rules.every((r) => r.pass), rules };
}
