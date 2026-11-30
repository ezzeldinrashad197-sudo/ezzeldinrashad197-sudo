import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const proxyPackagePath = require.resolve('proxy-addr/package.json');
const proxyPackage = JSON.parse(readFileSync(proxyPackagePath, 'utf8'));
assert.equal(proxyPackage.version, '2.0.8', 'proxy-addr must be pinned to the patched 2.0.8 release');

const expressPath = require.resolve('express');
const expressRequire = createRequire(expressPath);
const expressProxyPath = expressRequire.resolve('proxy-addr');
assert.equal(expressProxyPath, require.resolve('proxy-addr'), 'root Express must resolve the patched proxy-addr');

const firebaseToolsPackage = require.resolve('firebase-tools/package.json');
const firebaseToolsRequire = createRequire(firebaseToolsPackage);
let nestedExpressPath: string | undefined;
try { nestedExpressPath = firebaseToolsRequire.resolve('express'); } catch { nestedExpressPath = undefined; }
if (nestedExpressPath) {
  const nestedExpressRequire = createRequire(nestedExpressPath);
  const nestedProxyPath = nestedExpressRequire.resolve('proxy-addr');
  const nestedProxyPackage = JSON.parse(readFileSync(nestedProxyPath.replace(/index\\.js$/, 'package.json'), 'utf8'));
  assert.equal(nestedProxyPackage.version, '2.0.8', 'firebase-tools Express must resolve patched proxy-addr');
}

console.log('PROXY_ADDR_PATCH_VERSION_GUARD_PASS');
