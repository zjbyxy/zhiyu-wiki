import fs from 'node:fs/promises';
import path from 'node:path';
const lock=JSON.parse(await fs.readFile('package-lock.json','utf8'));
const rows=[],texts=[];
for(const [dir,entry] of Object.entries(lock.packages)) {
 if(!dir||entry.dev||entry.link)continue;
 const name=dir.slice(dir.lastIndexOf('node_modules/')+13);
 let pkg;try{pkg=JSON.parse(await fs.readFile(path.join(dir,'package.json'),'utf8'));}catch{}
 if(!pkg&&!entry.optional)throw Error('缺少生产依赖 '+name);
 if(pkg&&pkg.version!==entry.version)throw Error('请先按锁文件安装依赖 '+name);
 const license=entry.license||pkg?.license||'UNKNOWN';
 rows.push(`| ${name} | ${entry.version} | ${typeof license==='string'?license:JSON.stringify(license)} | ${pkg?'已安装':'平台可选依赖，未安装'} |`);
 if(pkg){
  const files=(await fs.readdir(dir)).filter(n=>/^(licen[cs]e|copying|notice)(\.|$|-)/i.test(n));
  if(!files.length){
   const parent=lock.packages['node_modules/@napi-rs/canvas'];
   if(!name.startsWith('@napi-rs/canvas-')||parent?.version!==pkg.version||parent.license!==license)
     throw Error('需人工核对许可正文 '+name);
   rows[rows.length-1]=rows.at(-1).replace('已安装','平台包未附独立许可正文，参见同版本 @napi-rs/canvas，发行前人工核对');
  }
  for(const file of files){const stat=await fs.stat(path.join(dir,file));if(stat.isFile())texts.push(`## ${name} ${entry.version} — ${file}\n\n\`\`\`text\n${await fs.readFile(path.join(dir,file),'utf8')}\n\`\`\`\n`);}
 }
}
// Preserve the native component inventory without copying machine paths from the SBOM.
const native='node_modules/@napi-rs/canvas-win32-x64-msvc';
if(process.platform==='win32' && process.arch==='x64'){
  const {components}=JSON.parse(await fs.readFile(path.join(native,'sbom.cdx.json'),'utf8'));
  if(!components?.length)throw Error('缺少 Win32 原生组件清单');
  const inventory=components.map(c=>{
    const license=c.licenses?.map(l=>l.expression||l.license?.name||l.license?.id).filter(Boolean).join(', ');
    return '| '+c.name+' | '+(c.version||'—')+' | '+(license||'未列明，待核对')+' |';
  });
  texts.push(['## Windows x64 原生组件清单','',
    '来源为 @napi-rs/canvas-win32-x64-msvc 的 sbom.cdx.json。清单可能包含构建工具，不等于最终静态链接清单。此处仅列出上游声明，分发前还需核对原生组件的许可正文及其他要求。','',
    '| 组件 | 版本 | 许可声明 |','| --- | --- | --- |',...inventory,''].join('\n'));
  console.log('Windows native SBOM:',inventory.length,'entries,',inventory.filter(r=>r.includes('待核对')).length,'unspecified');
}
await fs.writeFile('THIRD_PARTY_NOTICES.md',`# 第三方依赖与许可\n\n由 package-lock.json 及本机已安装生产依赖生成。平台可选依赖是否随包分发以实际安装包为准；Electron 运行时的 LICENSE 与 LICENSES.chromium.html 由打包工具随运行时提供。没有采集私人知识库文件。\n\n| 包 | 版本 | 声明许可 | 状态 |\n| --- | --- | --- | --- |\n${rows.join('\n')}\n\n${texts.join('\n')}`);
console.log(`Notices: ${rows.length} locked production packages, ${texts.length} notice and inventory sections`);
if(rows.some(r=>r.includes('UNKNOWN')))throw Error('存在未声明许可的依赖，请检查 THIRD_PARTY_NOTICES.md');
