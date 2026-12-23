import { startDbApp } from './db-app.js';

startDbApp(3002).catch((err) => {
  console.error(err);
  process.exit(1);
});
