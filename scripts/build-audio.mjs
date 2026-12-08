import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const at = path => fileURLToPath(new URL(path, import.meta.url));
const faust = at('../node_modules/@grame/faustwasm/');
const output = at('../public/faust/');
const samples = at('../public/audio/');
const kit = at('../drumkits/Roland TR-909/');
const voices = JSON.parse(await readFile(at('../kit.json'), 'utf8'));
const temporary = await mkdtemp(join(tmpdir(), 'meshdrums-faust-'));

try {
  await Promise.all([mkdir(output, { recursive: true }), mkdir(samples, { recursive: true })]);
  // The local kit is the source of truth. Copy the selected WAVs without modifying them.
  for (const { id, file } of voices) {
    await copyFile(join(kit, file), join(samples, id + '.wav')).catch(error => {
      throw new Error('Не удалось прочитать drumkits/Roland TR-909/' + file, { cause: error });
    });
  }
  await copyFile(join(kit, 'TR909SET.TXT'), join(samples, 'TR909SET.TXT'));

  for (const name of ['meshdrums', 'drums', 'post']) {
    execFileSync(process.execPath, [
      join(faust, 'scripts/faust2wasm.js'), at('../audio/' + name + '.dsp'), temporary, '-no-template',
    ], { stdio: 'inherit' });
    await Promise.all([
      copyFile(join(temporary, 'dsp-module.wasm'), join(output, name + '.wasm')),
      copyFile(join(temporary, 'dsp-meta.json'), join(output, name + '.json')),
    ]);
  }
  await copyFile(join(faust, 'COPYING.txt'), join(output, 'COPYING.txt'));
  // Faust serializes its worklet classes at runtime. Serve the library without minifying it.
  const runtime = await readFile(join(faust, 'dist/esm/index.js'), 'utf8');
  await writeFile(join(output, 'faustwasm.js'), runtime.replace(/\n\/\/# sourceMappingURL=.*$/m, ''));
} finally {
  await rm(temporary, { recursive: true, force: true });
}
