module.exports = {
  apps: [
    {
      name: 'scraper',
      script: 'bun',
      args: '--aot-program-file dist/apps/scraper/main.aot',
      env: { NODE_ENV: 'production' },
      out_file: './logs/scraper.log',
    },
    {
      name: 'server',
      script: 'bun',
      args: '--aot-program-file dist/apps/api/main.aot',
      env: { NODE_ENV: 'production' },
      out_file: './logs/server.log',
    },
    {
      name: 'admin',
      script: 'bun',
      args: '--aot-program-file dist/apps/admin/main.aot',
      env: { NODE_ENV: 'production' },
      out_file: './logs/admin.log',
    },
    {
      name: 'checker',
      script: 'bun',
      args: '--aot-program-file dist/apps/checker/main.aot',
      env: { NODE_ENV: 'production' },
      out_file: './logs/checker.log',
    },
    {
      name: 'telegram',
      script: 'bun',
      args: '--aot-program-file dist/apps/telegram/main.aot',
      env: { NODE_ENV: 'production' },
      out_file: './logs/telegram.log',
    },
    {
      name: 'elastic-sync',
      script: 'bun',
      args: '--aot-program-file dist/apps/elastic-sync/main.aot',
      env: { NODE_ENV: 'production' },
      out_file: './logs/sync.log',
    },
    {
      name: 'simplex',
      script: 'bun',
      args: '--aot-program-file dist/apps/simplex/main.aot',
      env: { NODE_ENV: 'production' },
      out_file: './logs/simplex.log',
    },
  ],
};
