import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { dirname, join, parse } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';

const rootRequire = createRequire(import.meta.url);

function findPackageJson(entryPath: string, expectedName: string): { path: string; version: string } {
  let current = dirname(entryPath);
  const filesystemRoot = parse(current).root;
  while (current !== filesystemRoot) {
    const candidate = join(current, 'package.json');
    if (existsSync(candidate)) {
      const metadata = JSON.parse(readFileSync(candidate, 'utf8')) as { name?: string; version?: string };
      if (metadata.name === expectedName && metadata.version) {
        return { path: candidate, version: metadata.version };
      }
    }
    current = dirname(current);
  }
  throw new Error(`Could not locate package metadata for ${expectedName} from ${entryPath}`);
}

function assertPatchedResolution(fromPath: string, label: string): string {
  const scopedRequire = createRequire(fromPath);
  const resolvedEntry = scopedRequire.resolve('proxy-addr');
  const metadata = findPackageJson(resolvedEntry, 'proxy-addr');
  assert.equal(metadata.version, '2.0.8', `${label} must resolve patched proxy-addr 2.0.8`);
  return resolvedEntry;
}

const rootProxyEntry = assertPatchedResolution(import.meta.url, 'Application root');
const expressEntry = rootRequire.resolve('express');
const expressProxyEntry = assertPatchedResolution(expressEntry, 'Application Express');
assert.equal(expressProxyEntry, rootProxyEntry, 'Application Express must resolve the root patched proxy-addr');

const firebaseToolsEntry = rootRequire.resolve('firebase-tools');
const firebaseToolsRequire = createRequire(firebaseToolsEntry);
let nestedExpressEntry: string | undefined;
try { nestedExpressEntry = firebaseToolsRequire.resolve('express'); } catch { nestedExpressEntry = undefined; }
if (nestedExpressEntry) {
  assertPatchedResolution(nestedExpressEntry, 'Firebase Tools Express');
}

const proxyAddr = rootRequire('proxy-addr') as {
  compile: (subnets: string[]) => (address: string, index: number) => boolean;
};
const malformedMappedSubnet = proxyAddr.compile(['::ffff:10.0.0.0/8']);
assert.equal(
  malformedMappedSubnet('192.0.2.1', 0),
  false,
  'An IPv4-mapped IPv6 subnet with an IPv4-sized prefix must not trust unrelated IPv4 clients'
);
const correctlySizedMappedSubnet = proxyAddr.compile(['::ffff:10.0.0.0/104']);
assert.equal(
  correctlySizedMappedSubnet('10.1.2.3', 0),
  true,
  'A correctly sized IPv4-mapped IPv6 subnet must continue to trust its intended IPv4 range'
);

console.log('PROXY_ADDR_PATCH_VERSION_AND_BEHAVIOR_PASS');
