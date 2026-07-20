// Build check: runs `node --check` over every .js file in src/.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function walk(dir) {
  let files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files = files.concat(walk(full));
    else if (entry.name.endsWith('.js')) files.push(full);
  }
  return files;
}

const files = walk(path.join(__dirname, '..', 'src'));
let failed = false;
for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    failed = true;
    console.error(`SYNTAX ERROR in ${file}\n${err.stderr}`);
  }
}
if (failed) process.exit(1);
console.log(`OK — ${files.length} files pass node --check.`);
