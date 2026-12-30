import fs from 'node:fs';
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
for (const group of ['dependencies', 'devDependencies'])
  for (const name of Object.keys(pkg[group]))
    pkg[group][name] = JSON.parse(
      fs.readFileSync(`node_modules/${name}/package.json`, 'utf8')
    ).version;
fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n');
