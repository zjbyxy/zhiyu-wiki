import fs from 'node:fs';
import path from 'node:path';

/** Validate a whole-library move; never accept an arbitrary renderer-supplied path. */
export function validateTrashTarget(
  currentRoot: string,
  requestedRoot: unknown,
  protectedPaths: string[]
) {
  if (typeof requestedRoot !== 'string' || requestedRoot !== currentRoot)
    throw new Error('知识库已切换，请重新选择要删除的库');
  const root = path.resolve(currentRoot);
  const stat = fs.lstatSync(root);
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(root) !== currentRoot)
    throw new Error('知识库路径发生变化，已取消删除');
  if (root === path.parse(root).root) throw new Error('不能将磁盘根目录作为知识库删除');
  for (const protectedPath of protectedPaths) {
    const relative = path.relative(root, path.resolve(protectedPath));
    if (
      !relative ||
      (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))
    )
      throw new Error('此知识库包含应用或系统工作目录，请使用文件管理器核对');
  }
  for (const name of ['wiki', '.llmwiki']) {
    const directory = fs.lstatSync(path.join(root, name));
    if (!directory.isDirectory() || directory.isSymbolicLink())
      throw new Error('知识库目录结构发生变化，已取消删除');
  }
  return { root, device: stat.dev, inode: stat.ino };
}
