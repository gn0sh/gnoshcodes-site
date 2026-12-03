// dist/Code.gs must equal a fresh build, parse as one script, and src/ must stay Apps Script-compatible.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildCode, listSources, DIST_PATH, ROOT } from '../build.mjs';

test('dist/Code.gs is fresh (run `npm run build` and commit it if this fails)', () => {
  assert.equal(readFileSync(DIST_PATH, 'utf8'), buildCode());
});

test('dist/Code.gs parses as one script (no duplicate top-level names across files)', () => {
  assert.doesNotThrow(() => new vm.Script(buildCode(), { filename: 'Code.gs' }));
});

test('src/ uses only what Apps Script V8 has, and no DriveApp or GmailApp (§12.1)', () => {
  const banned = [
    [/\bimport\s|\bexport\s|\brequire\(/, 'modules'],
    [/\bBuffer\b|\bprocess\.|\bTextEncoder\b|\bTextDecoder\b|\bsetTimeout\b|\bsetInterval\b/, 'Node/browser globals'],
    [/\bnew URL\(|\bURLSearchParams\b|(?<![.\w])fetch\(/,'URL/fetch (use UrlFetchApp and manual parsing)'],
    [/\bDriveApp\b|\bGmailApp\b|\bDocumentApp\b/, 'broad-scope services'],
    // The Drive advanced service is enabled in the manifest only so Google turns the Drive API on for the script's
    // project (F14); the code still calls Drive REST through UrlFetchApp, never the `Drive.` service object.
    [/(?<![.\w])Drive\s*\./, 'the Drive advanced service object (use drive.gs REST helpers)'],
    [/\beval\(|\bnew Function\(/, 'eval'],
  ];
  for (const { name, path } of listSources()) {
    const code = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    for (const [re, what] of banned) assert.ok(!re.test(code), `src/${name} uses ${what}`);
  }
});

test('appsscript.json matches §12.1', () => {
  const m = JSON.parse(readFileSync(join(ROOT, 'appsscript.json'), 'utf8'));
  assert.equal(m.timeZone, 'America/Chicago');
  assert.equal(m.runtimeVersion, 'V8');
  assert.deepEqual(m.webapp, { executeAs: 'USER_DEPLOYING', access: 'ANYONE_ANONYMOUS' });
  const doc = readFileSync(join(ROOT, '..', '..', 'docs', 'architecture', 'print-desk.md'), 'utf8');
  const section = doc.slice(doc.indexOf('### 12.1'), doc.indexOf('### 12.2'));
  const scopesLine = section.slice(section.indexOf('"oauthScopes"'));
  const docScopes = [...scopesLine.slice(0, scopesLine.indexOf('(all under')).matchAll(/`([a-z._]+)`/g)].map(
    (x) => `https://www.googleapis.com/auth/${x[1]}`,
  );
  assert.equal(docScopes.length, 7, 'scopes parsed from §12.1');
  assert.deepEqual([...m.oauthScopes].sort(), docScopes.sort());
});

test('manifest: the Drive advanced service is enabled (F14) and the scope list is exactly the seven of §12.1', () => {
  const m = JSON.parse(readFileSync(join(ROOT, 'appsscript.json'), 'utf8'));
  assert.deepEqual(m.dependencies, { enabledAdvancedServices: [{ userSymbol: 'Drive', serviceId: 'drive', version: 'v3' }] });
  assert.deepEqual(m.oauthScopes, [
    'https://www.googleapis.com/auth/spreadsheets.currentonly',
    'https://www.googleapis.com/auth/drive.file',
    'https://www.googleapis.com/auth/script.send_mail',
    'https://www.googleapis.com/auth/script.external_request',
    'https://www.googleapis.com/auth/script.scriptapp',
    'https://www.googleapis.com/auth/userinfo.email',
    'https://www.googleapis.com/auth/script.container.ui',
  ]);
});
