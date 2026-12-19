echo "Migrating PRODUCTION database..."
NODE_ENV=production bun src/platform/db/migrate.ts
