process.env.VANTAGE_MODE = process.env.VANTAGE_MODE || 'off';
import express from 'express';
import pg from 'pg';
import { vantageMiddleware } from '../src/sdk/express.js';

// DB-backed variant of the sample app, used by the testcontainers e2e.
// Vantage injects DATABASE_URL pointing at an ephemeral PostgreSQL
// container (see containers: in vantage.config.yaml).
if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is not set. Run via vantage record/test with a postgresql container configured.');
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
// The ephemeral container may stop before the app does; don't crash on it.
pool.on('error', () => {});

async function initDb() {
  await pool.query(
    'CREATE TABLE IF NOT EXISTS todos (id SERIAL PRIMARY KEY, title TEXT NOT NULL)'
  );
  const { rows } = await pool.query('SELECT COUNT(*)::int AS count FROM todos');
  if (rows[0].count === 0) {
    await pool.query(
      "INSERT INTO todos (title) VALUES ('Learn Keploy and Vantage'), ('Build Vantage')"
    );
  }
}

const app = express();
app.use(express.json());
app.use(vantageMiddleware);

app.get('/api/todos', async (_req, res) => {
  const { rows } = await pool.query('SELECT id, title FROM todos ORDER BY id');
  res.json(rows);
});

app.post('/api/todos', async (req, res) => {
  const { title } = req.body;
  if (!title) {
    return res.status(400).json({ error: 'Title is required' });
  }
  const { rows } = await pool.query(
    'INSERT INTO todos (title) VALUES ($1) RETURNING id, title',
    [title]
  );
  res.status(201).json(rows[0]);
});

export async function startDbApp(port: number) {
  await initDb();
  return app.listen(port, () => {
    console.log(`DB Sample App listening on port ${port}`);
  });
}

export default app;
