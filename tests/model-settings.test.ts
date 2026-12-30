import test from 'node:test';
import assert from 'node:assert/strict';
import { updateModelSettings } from '../electron/model-settings';
import { completionEndpoint, modelProviders, providerFor } from '../src/model-providers';
const encrypt = (s: string) => 'encrypted:' + s;
const old = {
  baseUrl: 'https://api.example.com/v1',
  model: 'old',
  encryptedKey: 'encrypted:secret',
  consent: true
};

test('blank key is retained only for the same exact completion destination', () => {
  for (const baseUrl of [
    'https://api.example.com/v1/',
    'https://api.example.com/v1/chat/completions/'
  ]) {
    assert.equal(
      updateModelSettings(old, { baseUrl, model: 'new', key: '', consent: true }, encrypt)
        .encryptedKey,
      old.encryptedKey
    );
    assert.equal(completionEndpoint(baseUrl), 'https://api.example.com/v1/chat/completions');
  }
  for (const baseUrl of [
    'https://another.example.com/v1',
    'https://api.example.com/other',
    'https://api.example.com:8443/v1'
  ]) {
    assert.equal(
      updateModelSettings(old, { baseUrl, model: 'new', key: '', consent: false }, encrypt)
        .encryptedKey,
      undefined
    );
  }
  assert.equal(old.encryptedKey, 'encrypted:secret');
});
test('new keys are encrypted and invalid destinations cannot retain credentials', () => {
  assert.equal(
    updateModelSettings(
      old,
      { baseUrl: 'https://new.example.com', model: 'm', key: ' new-key ', consent: true },
      encrypt
    ).encryptedKey,
    'encrypted:new-key'
  );
  for (const baseUrl of [
    'http://remote.example.com',
    'https://user:pass@api.example.com/v1',
    'https://api.example.com/v1?key=bad'
  ]) {
    assert.throws(() =>
      updateModelSettings(old, { baseUrl, model: 'm', key: '', consent: true }, encrypt)
    );
  }
});
test('five presets resolve to supported HTTPS chat completion endpoints', () => {
  assert.equal(modelProviders.length, 5);
  assert.equal(
    completionEndpoint('https://api.deepseek.com'),
    'https://api.deepseek.com/chat/completions'
  );
  assert.equal(
    completionEndpoint('https://api.deepseek.com/'),
    'https://api.deepseek.com/chat/completions'
  );
  for (const p of modelProviders) {
    assert.equal(providerFor(p.baseUrl, p.model)?.id, p.id);
    assert.ok(completionEndpoint(p.baseUrl).endsWith('/chat/completions'));
    assert.ok(p.baseUrl.startsWith('https://'));
  }
});
