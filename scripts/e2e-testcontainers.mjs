// Real testcontainers smoke test: starts actual PostgreSQL and MongoDB
// containers through vantage's own startContainers(), verifies each one
// answers a query, and stops them. Requires Docker (GitHub's Ubuntu
// runners have it preinstalled). Run after `npm run build`.
import { startContainers, stopContainers } from '../dist/engine/containers.js';

const states = await startContainers([
  { type: 'postgresql', env_var: 'DATABASE_URL' },
  { type: 'mongodb', env_var: 'MONGODB_URI' },
]);

let failed = false;
try {
  const [pg, mongo] = states;

  if (!pg.connectionString.startsWith('postgresql://')) {
    throw new Error(`Unexpected Postgres connection string: ${pg.connectionString}`);
  }
  const pgResult = await pg.container.exec([
    'psql', '-U', pg.container.getUsername(), '-d', pg.container.getDatabase(),
    '-tAc', 'SELECT 1',
  ]);
  if (pgResult.output.trim() !== '1') {
    throw new Error(`Postgres query failed: ${pgResult.output}`);
  }
  console.log('PostgreSQL container: query OK');

  if (!mongo.connectionString.includes('directConnection=true')) {
    throw new Error(`Mongo connection string missing directConnection: ${mongo.connectionString}`);
  }
  const mongoResult = await mongo.container.exec([
    'mongosh', '--quiet', '--eval', 'db.runCommand({ ping: 1 }).ok',
  ]);
  if (!mongoResult.output.includes('1')) {
    throw new Error(`Mongo ping failed: ${mongoResult.output}`);
  }
  console.log('MongoDB container: ping OK');
} catch (err) {
  failed = true;
  console.error(err);
} finally {
  await stopContainers(states);
}

process.exit(failed ? 1 : 0);
