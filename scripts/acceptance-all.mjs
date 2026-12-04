import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const programs = [
  'examples/acceptance.mjs',
  'examples/volume-acceptance.mjs',
];

for (const program of programs) {
  process.stdout.write('\n== ' + program + ' ==\n');
  const result = spawnSync(process.execPath,
    ['--disable-warning=ExperimentalWarning', join(root, program)], { stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
