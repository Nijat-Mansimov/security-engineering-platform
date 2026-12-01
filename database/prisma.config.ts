import path from 'node:path';
import { defineConfig } from 'prisma/config';

// Prisma CLI configuration. Migrations live in database/migrations (not the
// Prisma default prisma/migrations) to match the repository layout.
// Connection strings always come from the process environment; when this file
// is present Prisma does not auto-load .env files.
export default defineConfig({
  schema: path.join(__dirname, 'prisma', 'schema.prisma'),
  migrations: {
    path: path.join(__dirname, 'migrations'),
  },
});
