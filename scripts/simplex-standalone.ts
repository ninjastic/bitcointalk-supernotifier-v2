import { dlopen, suffix } from 'bun:ffi';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Bun extracts the bundled addon separately. Preload its shared library and
// siblings together so the dynamic linker can resolve their relative paths.
async function start() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'supernotifier-simplex-'));
  try {
    for (const file of Bun.embeddedFiles as File[]) {
      if (file.name.includes('libs/')) {
        await Bun.write(path.join(directory, path.basename(file.name)), file);
      }
    }
    dlopen(path.join(directory, `libsimplex.${suffix}`), {
      chat_close_store: { args: ['ptr'], returns: 'ptr' },
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }

  require('../src/apps/simplex/main');
}
void start();
