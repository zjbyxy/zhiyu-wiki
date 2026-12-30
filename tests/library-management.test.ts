import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { validateTrashTarget } from '../electron/library-management';

test('trash target must be the opened library and cannot contain a protected app directory', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'llmwiki-management-')));
  fs.mkdirSync(path.join(root, 'wiki'));
  fs.mkdirSync(path.join(root, '.llmwiki'));
  assert.equal(validateTrashTarget(root, root, []).root, root);
  assert.throws(() => validateTrashTarget(root, path.dirname(root), []), /已切换/);
  assert.throws(() => validateTrashTarget(root, root, [path.join(root, 'app')]), /包含应用/);
  assert.throws(() => validateTrashTarget(root, root, [root]), /包含应用/);
  assert.equal(validateTrashTarget(root, root, [root + '-unrelated']).root, root);
  fs.rmdirSync(path.join(root, 'wiki'));
  assert.throws(() => validateTrashTarget(root, root, []));
  fs.rmdirSync(path.join(root, '.llmwiki'));
  fs.rmdirSync(root);
});
