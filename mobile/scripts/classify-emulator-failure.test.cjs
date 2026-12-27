'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { classifyEmulatorFailure } = require('./classify-emulator-failure.cjs');

function fixture(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'persai-emulator-'));
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

test('retries a blocking system Launcher ANR, even with failed JUnit', (t) => {
  const dir = fixture({
    'window.xml': '<node text="Pixel Launcher isn&#39;t responding" />',
    'smoke-started': '',
    'junit.xml': '<failure>PIN not visible</failure>',
    'logcat.txt': 'ANR in com.google.android.apps.nexuslauncher',
  });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(classifyEmulatorFailure(dir).retry, true);
});

test('retries the actual CI hierarchy, preserving diagnostics', (t) => {
  const dir = fixture({
    'window.xml': '<node text="Pixel Launcher isn\'t responding" resource-id="android:id/alertTitle"/>',
    'smoke-started': '',
    'junit.xml': '<failure>PIN selector not visible</failure>',
  });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(classifyEmulatorFailure(dir).retry, true);
});

test('does not retry normal Maestro assertion failures or app crashes', (t) => {
  const dir = fixture({
    'window.xml': '<node text="Сообщение ассистенту" />',
    'smoke-started': '',
    'junit.xml': '<failure>Expected note is visible</failure>',
    'logcat.txt': 'ANR in com.paigent.app',
  });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(classifyEmulatorFailure(dir).retry, false);
});

test('does not mistake earlier Launcher ANR for a product test failure', (t) => {
  const dir = fixture({
    'window.xml': '<node text="PersAI home" />',
    'smoke-started': '',
    'junit.xml': '<failure>Notes are missing</failure>',
    'logcat.txt': 'ANR in com.android.launcher3',
  });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(classifyEmulatorFailure(dir).retry, false);
});

test('one retry allowed when the emulator runner never invoked smoke', (t) => {
  const dir = fixture({});
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(classifyEmulatorFailure(dir).retry, true);
});

test('does not retry a script failure after smoke started without system ANR', (t) => {
  const dir = fixture({ 'smoke-started': '', 'logcat.txt': 'FATAL EXCEPTION in com.paigent.app' });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(classifyEmulatorFailure(dir).retry, false);
});


test('native PIN flow matches Android 35 credential hierarchy captured in CI #384', () => {
  const unlock = fs.readFileSync(path.join(__dirname, '..', '.maestro', 'unlock.yaml'), 'utf8');
  // Exact resource-id observed in a real Android 35 default-system-image UI dump.
  const androidSystemCredential = 'com.android.systemui:id/lockPassword';
  const selectors = [...unlock.matchAll(/^\s*id:\s*"([^"]+)"/gm)].map(match => match[1]);
  assert.equal(selectors.length, 2, 'both wait and tap must target the Android credential input');
  for (const selector of selectors) {
    assert.match(androidSystemCredential, new RegExp(selector));
  }
  assert.match(unlock, /inputText:\s*"2468"/);
  assert.match(unlock, /pressKey:\s*Enter/);
  assert.match(unlock, /visible:\s*"Сообщение ассистенту"/);
  assert.doesNotMatch(unlock, /skipAuth|bypass|mockAuthentication/i);
});


test('native note smoke edits the note by tapping its text (CI #410)', () => {
  const flow = fs.readFileSync(path.join(__dirname, '..', '.maestro', 'flows', 'smoke.yaml'), 'utf8');
  let at = flow.indexOf('# 4. Create/edit a real SQLCipher note');
  assert.ok(at >= 0, 'note flow exists');
  // The list shows the same words, so typing must wait for the opened card and its input.
  for (const step of ['id: "note-body-input"', 'inputText: "Native smoke note"', 'id: "note-save-button"',
    '- tapOn: "Открыть заметку Native smoke note"', 'id: "note-text"', 'timeout: 15000', '- tapOn:\n    id: "note-text"',
    'id: "note-body-input"', 'timeout: 15000', '- eraseText', 'inputText: "Edited offline content"', 'id: "note-save-button"']) {
    const next = flow.indexOf(step, at);
    assert.ok(next > at, 'missing or out of order: ' + step);
    at = next + step.length;
  }
});
