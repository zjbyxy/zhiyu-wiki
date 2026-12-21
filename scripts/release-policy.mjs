import {createHash} from 'node:crypto';
import {readFileSync,lstatSync} from 'node:fs';
import path from 'node:path';

export const sha256=data=>createHash('sha256').update(data).digest('hex');
export const sampleHash=data=>sha256(data.toString('utf8').replaceAll('\r\n','\n'));
// Only these individually reviewed screenshots from the isolated example are public.
const screenshots={
  "docs/preview/chat.png": "530b5650502e0bcdb933e609abd3376b8a4bec06c5060b2d995077c58e55ffc2",
  "docs/preview/review.png": "988d7fd7c7f1c9576a17778d0a5b4888ddcb6c56ad495df0655407b17ab10639",
  "docs/preview/wiki.png": "51ec38fa90feed1773331827d8439173e42d0ad25b4210fe01bb05a805d73c15"
};
export function reviewedScreenshot(bytes){
  return bytes[0]===137 && Object.values(screenshots).includes(sha256(bytes));
}
const rules=[
  ['服务密钥',/\b(?:sk-(?:proj-)?[\w-]{24,}|gh[pousr]_[\w]{32,}|github_pat_[\w]{30,}|npm_[\w]{30,}|AKIA[A-Z0-9]{16})\b/],
  ['私钥',/-----BEGIN (?:[A-Z\d]+ )*PRIVATE KEY-----/],
  ['硬编码凭据',/(?:["']?(?:api[_-]?key|access[_-]?token|encryptedKey|client[_-]?secret|password|_authToken|key)["']?\s*[:=]\s*["'][\w+/=.-]{24,}["']|_authToken\s*=\s*[\w.-]{10,}|Bearer\s+[\w.=+/~-]{24,})/i],
  ['本机路径',/(?:[a-z]:[\\/]+(?:Users[\\/]+[^\\/\s"']+|[^\\/\s"']+[\\/]+(?:[^\\/\s"']+工作区|Projects)[\\/]+)|\/(?:Users|home)\/[^/\s]+\/)/i],
  ['带凭据的 URL',/https?:\/\/[^\s/@:]+:[^\s/@]+@/i]
];
export function issues(data){
  if(data.includes(0))return ['二进制内容'];
  // Two deliberately invalid endpoint fixtures in the authentication tests.
  const text=data.toString('utf8').replace(/https:\/\/user:(?:pass@api\.example|password@example)\.com\/v1(?=['"])/g,'');
  return rules.filter(([,pattern])=>pattern.test(text)).map(([reason])=>reason);
}
export function privatePath(name){
  if(!name.startsWith('example-library/') && /(^|\/)(raw|sources|wiki)\//i.test(name))return true;
  if(/(^|\/)(\.obsidian|\.trash|\.ssh|\.aws|\.git-credentials|.*\.(?:bak|sqlite3|db-wal|db-shm))($|\/)/i.test(name))return true;
  return /(^|\/)(?:\.env(?:\..*)?|\.llmwiki|settings\.json|node_modules|test-results|\.test-build|\.git|.*\.(?:p12|pfx|pem|key|sqlite(?:-wal|-shm)?|db|log|exe|zip))($|\/)/i.test(name);
}
export function readPublicFile(root,name){
  const parts=name.split('/');
  if(privatePath(name)||/[:\\\x00-\x1f]/.test(name)||parts.some(p=>!p||p==='.'||p==='..'||/[ .]$/.test(p)))
    throw Error('拒绝发布路径 '+name);
  let file=root;
  for(const part of parts){
    file=path.join(file,part);
    if(lstatSync(file).isSymbolicLink())throw Error('拒绝目录链接或符号链接 '+name);
  }
  if(!lstatSync(file).isFile())throw Error('需要常规文件 '+name);
  const bytes=readFileSync(file);
  if(Object.hasOwn(screenshots,name)){
    if(sha256(bytes)!==screenshots[name])throw Error('截图已变更，请重新审核 '+name);
    return bytes;
  }
  const hits=issues(bytes);
  if(hits.length)throw Error('请人工核对 '+name+'（'+hits.join('、')+'）');
  return bytes;
}
export function publicFiles(root){
  const manifest='scripts/public-files.json';
  const {files,examples}=JSON.parse(readPublicFile(root,manifest));
  const names=[...files,...Object.keys(examples)].sort();
  const entries=Object.create(null);
  if(!names.includes(manifest)||new Set(names.map(n=>n.toLowerCase())).size!==names.length)
    throw Error('发布清单缺失或文件名冲突');
  for(const name of names){
    const data=readPublicFile(root,name);
    if(name.startsWith('example-library/')&&examples[name]!==sampleHash(data))
      throw Error('示例资料已变化，请先检查是否包含个人内容 '+name);
    if(name==='.npmrc'&&data.toString().trim()!=='fund=false')throw Error('请核对 .npmrc');
    entries[name]=data;
  }
  const pkg=JSON.parse(entries['package.json']);
  const lock=JSON.parse(entries['package-lock.json']);
  if(pkg.version!==lock.version||pkg.version!==lock.packages[''].version||
    pkg.build.directories.output!=='release-'+pkg.version||!/^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(pkg.version))
    throw Error('版本或输出目录不一致');
  const resources=pkg.build.extraResources;
  const expected=Object.keys(examples).filter(n=>n.endsWith('.md')).map(n=>n.slice('example-library/'.length)).sort();
  if(resources.length!==1||resources[0].from!=='example-library'||resources[0].to!=='example-library'||
    JSON.stringify([...resources[0].filter].sort())!==JSON.stringify(expected))
    throw Error('安装包和源码包的示例文件列表不一致');
  return entries;
}
