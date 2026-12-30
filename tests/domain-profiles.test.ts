import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  getDomainProfile,
  listDomainProfiles,
  registerDomainProfile
} from '../electron/domain-profiles';
import { Intelligence, validateOptions } from '../electron/intelligence';
import { Library } from '../electron/library';
import { defaultRetrieval } from '../src/intelligence-types';

test('validateOptions accepts valid domain profiles and rejects unknown ones', () => {
  assert.equal(validateOptions({ ...defaultRetrieval }).domain, 'auto');
  assert.equal(validateOptions({ ...defaultRetrieval, domain: 'general' }).domain, 'general');
  assert.equal(validateOptions({ ...defaultRetrieval, domain: 'standards' }).domain, 'standards');
  assert.throws(() => validateOptions({ ...defaultRetrieval, domain: 'unknown' }), /无效领域预设/);
});

test('general profile disables building topic narrowing, local choices and GB clause interception', () => {
  const general = getDomainProfile('general');
  const auto = getDomainProfile('auto');
  const standards = getDomainProfile('standards');

  assert.equal(general.enableClauseLookup, false);
  assert.equal(general.resolveTopic('疏散通道净宽要求是多少？'), undefined);
  assert.ok(auto.resolveTopic('疏散通道净宽要求是多少？'));
  assert.ok(standards.resolveTopic('疏散通道净宽要求是多少？'));

  const sampleEvidence = [
    {
      id: 1,
      path: 'sources/a.md',
      title: '办公楼与住宅走道',
      location: 'sources/a.md',
      text: '办公楼疏散通道净宽不应小于 1.4m。住宅疏散通道净宽不应小于 1.1m。',
      hash: 'h1',
      score: 1
    }
  ];
  assert.deepEqual(general.localChoices('疏散通道宽度', sampleEvidence), []);
  assert.ok(auto.localChoices('疏散通道宽度', sampleEvidence).length >= 2);
});

test('registerDomainProfile allows plugging in custom domain rules and restores cleanly', () => {
  const unregister = registerDomainProfile({
    id: 'legal-demo',
    label: '法律条文演示',
    description: '示例自定义领域',
    enableClauseLookup: false,
    enableScenarioRank: false,
    resolveTopic: (q) =>
      q.includes('民法典')
        ? {
            intent: undefined,
            terms: ['民法典'],
            accepts: (row) => row.text.includes('民法典')
          }
        : undefined,
    localChoices: () => []
  });
  try {
    assert.ok(listDomainProfiles().some((p) => p.id === 'legal-demo'));
    const profile = getDomainProfile('legal-demo');
    const topic = profile.resolveTopic('民法典合同效力');
    assert.ok(topic);
    assert.equal(
      topic.accepts({
        path: 'a.md',
        title: 'a',
        location: 'a',
        text: '民法典第 143 条',
        hash: 'x'
      }),
      true
    );
    assert.equal(
      topic.accepts({
        path: 'b.md',
        title: 'b',
        location: 'b',
        text: '无关内容',
        hash: 'y'
      }),
      false
    );
  } finally {
    unregister();
  }
  assert.equal(getDomainProfile('legal-demo').id, 'auto');
});

test('Intelligence respects domain=general without triggering building clarification or GB refusal', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-domain-profile-'));
  const lib = new Library(dir, true);
  try {
    fs.mkdirSync(path.join(dir, 'sources'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'sources', 'notes.md'),
      '# 通用笔记\n\n办公楼疏散通道净宽 1.4m，住宅疏散通道净宽 1.1m。提及 GB 50016 第 5.5.18 条。\n',
      'utf8'
    );
    lib.refresh();
    const calls: string[] = [];
    const intel = new Intelligence(
      lib,
      () => ({ baseUrl: 'http://localhost', key: 'k', model: 'mock', consent: true }),
      async (_cfg, _sys, user) => {
        calls.push(user);
        return JSON.stringify({
          answer: '办公楼 1.4m，住宅 1.1m [1]。',
          insufficient: false
        });
      }
    );
    intel.configure({ ...defaultRetrieval, domain: 'general' });
    const job = intel.ask('疏散通道宽度', undefined, false);
    const deadline = Date.now() + 5000;
    while (intel.busy && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    const doneJob = intel.state().job;
    const answer = intel.state().answers.find((a) => a.id === doneJob?.resultId);
    assert.ok(answer);
    assert.equal(calls.length, 1);
    assert.equal(answer.choices, undefined);
    assert.match(answer.answer, /1\.4m/);
  } finally {
    lib.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
