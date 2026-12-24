import fs from 'node:fs';
import path from 'node:path';

interface Target {
  name: string;
  aliases?: string[];
  entry: string;
  outBase: string;
  assets: string[];
  standalone?: { entry: string; assets: string[] };
  runtimeExternals?: string[];
}

const BULLMQ_LUA_ASSETS = 'node_modules/bullmq/dist/cjs/commands';

const TARGETS: Target[] = [
  {
    name: 'api',
    aliases: ['server'],
    entry: 'src/apps/api/main.ts',
    outBase: 'dist/apps/api/main',
    assets: [BULLMQ_LUA_ASSETS],
  },
  {
    name: 'admin',
    entry: 'src/apps/admin/main.ts',
    outBase: 'dist/apps/admin/main',
    assets: [BULLMQ_LUA_ASSETS],
  },
  {
    name: 'scraper',
    entry: 'src/apps/scraper/main.ts',
    outBase: 'dist/apps/scraper/main',
    assets: [BULLMQ_LUA_ASSETS],
  },
  {
    name: 'checker',
    entry: 'src/apps/checker/main.ts',
    outBase: 'dist/apps/checker/main',
    assets: [BULLMQ_LUA_ASSETS],
  },
  {
    name: 'telegram',
    entry: 'src/apps/telegram/main.ts',
    outBase: 'dist/apps/telegram/main',
    assets: [BULLMQ_LUA_ASSETS],
  },
  {
    name: 'elastic-sync',
    aliases: ['sync'],
    entry: 'src/apps/elastic-sync/main.ts',
    outBase: 'dist/apps/elastic-sync/main',
    assets: [BULLMQ_LUA_ASSETS],
  },
  {
    name: 'simplex',
    entry: 'src/apps/simplex/main.ts',
    outBase: 'dist/apps/simplex/main',
    assets: [BULLMQ_LUA_ASSETS],
    runtimeExternals: ['simplex-chat'],
    standalone: {
      entry: 'src/apps/simplex/standalone.ts',
      assets: ['node_modules/simplex-chat/libs'],
    },
  },
  {
    name: 'cli',
    entry: 'src/tools/cli.ts',
    outBase: 'dist/tools/cli',
    assets: [BULLMQ_LUA_ASSETS],
  },
];

interface Options {
  standalone: boolean;
  checkOnly: boolean;
  explainMode: string | null;
  development: boolean;
  requestedTargets: string[];
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    standalone: false,
    checkOnly: false,
    explainMode: null,
    development: false,
    requestedTargets: [],
  };

  for (const arg of argv) {
    if (arg === '--standalone') {
      options.standalone = true;
    } else if (arg === '--check-only') {
      options.checkOnly = true;
    } else if (arg === '--development') {
      options.development = true;
    } else if (arg === '--explain') {
      options.explainMode = '';
    } else if (arg.startsWith('--explain=')) {
      options.explainMode = arg.slice('--explain='.length);
    } else if (arg.startsWith('-')) {
      console.error(`Unknown flag: ${arg}`);
      process.exit(1);
    } else {
      options.requestedTargets.push(arg);
    }
  }

  return options;
}

function resolveTargets(requested: string[]): Target[] {
  if (requested.length === 0) {
    return TARGETS;
  }

  const resolved: Target[] = [];
  for (const name of requested) {
    const match = TARGETS.find((t) => t.name === name || t.aliases?.includes(name));
    if (!match) {
      const valid = TARGETS.map((t) =>
        t.aliases?.length ? `${t.name} (${t.aliases.join(', ')})` : t.name,
      ).join(', ');
      console.error(`Unknown target "${name}". Valid targets: ${valid}`);
      process.exit(1);
    }
    if (!resolved.includes(match)) {
      resolved.push(match);
    }
  }

  return resolved;
}

function formatSize(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} MB`;
}

function runTarget(target: Target, options: Options): void {
  const start = performance.now();

  if (options.checkOnly || options.explainMode !== null) {
    const args = ['check', '--aot'];
    if (options.explainMode !== null) {
      args.push(options.explainMode ? `--explain=${options.explainMode}` : '--explain');
    }
    args.push(target.entry);

    console.log(`\n==> Checking ${target.name} (${target.entry})`);
    const result = Bun.spawnSync(['bun', ...args], {
      stdout: 'inherit',
      stderr: 'inherit',
    });
    const elapsedMs = Math.round(performance.now() - start);
    if (result.exitCode !== 0) {
      console.error(`FAIL ${target.name} (${elapsedMs}ms, exit ${result.exitCode})`);
      process.exit(result.exitCode ?? 1);
    }
    console.log(`OK   ${target.name} (${elapsedMs}ms)`);
    return;
  }

  const outfile = options.standalone ? target.outBase : `${target.outBase}.aot`;
  const tmpOutfile = `${outfile}.tmp`;
  fs.mkdirSync(path.dirname(outfile), { recursive: true });
  fs.rmSync(tmpOutfile, { force: true });

  const args = [
    'compile',
    options.development ? '--development' : '--production',
    '--keep-names',
    '--compile-autoload-dotenv',
    '--main-fields',
    'main',
    '--main-fields',
    'module',
  ];

  const standalone = options.standalone ? target.standalone : undefined;
  if (!options.standalone) {
    args.push('--no-compile-runtime');
    if (target.runtimeExternals) {
      args.push('--compile-autoload-package-json');
      for (const ext of target.runtimeExternals) {
        args.push('--external', ext);
      }
    }
  }

  for (const asset of [...target.assets, ...(standalone?.assets ?? [])]) {
    args.push('--asset', asset);
  }

  args.push('--outfile', tmpOutfile, standalone?.entry ?? target.entry);

  console.log(`\n==> Building ${target.name} -> ${outfile}`);
  const result = Bun.spawnSync(['bun', ...args], {
    stdout: 'inherit',
    stderr: 'inherit',
  });

  if (result.exitCode !== 0) {
    fs.rmSync(tmpOutfile, { force: true });
    console.error(`FAIL ${target.name} (exit ${result.exitCode})`);
    process.exit(result.exitCode ?? 1);
  }

  fs.renameSync(tmpOutfile, outfile);
  const { size } = fs.statSync(outfile);
  const elapsedMs = Math.round(performance.now() - start);
  console.log(`OK   ${target.name}: ${outfile} (${formatSize(size)}, ${elapsedMs}ms)`);
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  const targets = resolveTargets(options.requestedTargets);
  const totalStart = performance.now();
  for (const target of targets) {
    runTarget(target, options);
  }
  const totalElapsedMs = Math.round(performance.now() - totalStart);
  console.log(`\nCompleted ${targets.length} target(s) in ${totalElapsedMs}ms`);
}

main();
