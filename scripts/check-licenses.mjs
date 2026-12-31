// Fails when a production dependency has a license that has not been reviewed.
import { execFileSync } from 'node:child_process';

const ALLOWED = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD']);
const output = execFileSync('pnpm', ['licenses', 'list', '--prod', '--json'], { encoding: 'utf8' });
const groups = Object.entries(JSON.parse(output));
const bad = groups.filter(([license]) => !ALLOWED.has(license));
for (const [license, packages] of bad) {
  console.error(`${license}: ${packages.map((p) => p.name).join(', ')}`);
}
const total = groups.reduce((n, [, packages]) => n + packages.length, 0);
if (total === 0) throw new Error('No dependencies found, so nothing was checked');
console.log(`${total} production dependencies checked, ${bad.length} unreviewed licenses`);
process.exitCode = bad.length > 0 ? 1 : 0;
