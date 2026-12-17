import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../DisputePro-MAX-Negatives-Panel.user.js', import.meta.url), 'utf8');

test('credit-report records are not exposed through window globals', () => {
  assert.doesNotMatch(source, /window\.__DP_MAX_(?:INQUIRIES|NEGATIVE_ACCOUNTS)__/);
  assert.match(source, /let latestNegativeAccounts = \[\];/);
});

test('API interception accepts only the two intended endpoint families', () => {
  const classifier = source.match(/function classifyApiEndpoint\(rawUrl\) \{([\s\S]*?)\n    \}/);
  assert.ok(classifier, 'endpoint classifier exists');
  assert.match(classifier[1], /url\.origin !== location\.origin/);
  assert.match(classifier[1], /creditReportsPath\.test/);
  assert.match(classifier[1], /disputesPath\.test/);
  assert.match(classifier[1], /return null;/);
  assert.doesNotMatch(classifier[1], /return ['"]api['"]/);
});

test('authenticated API requests validate the active client and origin', () => {
  const request = source.match(/async function requestApiJson\([\s\S]*?\n    \}/);
  assert.ok(request, 'API request helper exists');
  assert.match(request[0], /!isActiveClientUrl\(rawUrl\)/);
  assert.match(request[0], /requestUrl\.origin !== location\.origin/);
  assert.match(request[0], /credentials: ['"]include['"]/);
});

test('API response size is bounded before JSON parsing', () => {
  assert.match(source, /maxResponseBytes: 25 \* 1024 \* 1024/);
  assert.match(source, /declaredLength > API_CONFIG\.maxResponseBytes/);
  assert.match(source, /receivedBytes > API_CONFIG\.maxResponseBytes/);
  assert.match(source, /new TextEncoder\(\)\.encode\(body\)\.byteLength/);
});

test('report data is not persisted in browser storage or cookies', () => {
  assert.doesNotMatch(source, /localStorage|sessionStorage|indexedDB|document\.cookie/);
});

test('UI HTML templates contain no interpolated report data', () => {
  const templates = [...source.matchAll(/(?:panel|apiModal)\.innerHTML = \`([\s\S]*?)\`;/g)];
  assert.ok(templates.length >= 1, 'static UI HTML template exists');
  for (const template of templates) {
    assert.doesNotMatch(template[1], /\$\{/);
  }
  assert.match(source, /td\.textContent = displayApiValue\(value\)/);
});

test('userscript has no remote dependency directives', () => {
  const header = source.slice(0, source.indexOf('// ==/UserScript=='));
  assert.doesNotMatch(header, /^\s*\/\/ @(?:require|resource|connect)\b/m);
});

test('cross-bureau discrepancy scanner compares supported bureau fields safely', () => {
  assert.match(source, /function renderCrossBureauDiscrepancies\(\)/);
  assert.match(source, /const bureauOrder = \['EQUIFAX', 'EXPERIAN', 'TRANSUNION'\]/);
  assert.match(source, /normalizeComparisonValue\(bureaus\[code\]\[key\], key\)/);
  assert.match(source, /new Set\(values\.map\(item => item\.normalized\)\)/);
  assert.match(source, /Missing fields are not treated as mismatches/);
  assert.match(source, /not proof of inaccurate reporting/);
  assert.match(source, /cell\.textContent = entry \? displayApiValue\(entry\.raw\) : 'Not reported'/);
  assert.match(source, /apiAccountsCache = accounts/);
});
