import app from './app.js';
import { env } from './config/env.js';
import { connectDB } from './config/db.js';
import { startLocalMongo } from './config/local-mongo.js';
import { finishPendingErasures } from './services/account-erase.js';

/** Set by `npm run dev:local` to skip straight to the embedded database. */
const forceLocal = process.env.USE_LOCAL_DB === 'true';

let localMongo = null;

/**
 * Where MONGO_URI points, as "host/database". The URI can hold a user name and
 * password, so only this goes to the logs. Everything up to the last "@" is
 * dropped, which keeps out even a badly escaped password.
 */
const mongoTarget = env.mongoUri
  .replace(/^[^:]+:\/\//, '')
  .replace(/^.*@/s, '')
  .replace(/\?.*$/s, '');

/** Driver errors can quote the whole URI, so swap it for the safe label. */
const withoutUri = (message) => String(message).split(env.mongoUri).join(mongoTarget);

/**
 * Connects to MONGO_URI, and in development falls back to an embedded
 * MongoDB when that is unreachable — so the API starts even on a machine
 * with no MongoDB installed.
 */
async function connectWithFallback() {
  if (!forceLocal) {
    try {
      await connectDB();
      return 'configured';
    } catch (error) {
      if (env.isProd) {
        console.error('❌  MongoDB connection failed:', withoutUri(error.message));
        console.error('    Check MONGO_URI — refusing to start with a temporary database.');
        process.exit(1);
      }
      console.warn(`\n⚠️   Could not reach ${mongoTarget}`);
      console.warn('    (' + withoutUri(error.message) + ')');
      console.warn('    Falling back to an embedded MongoDB for local development.\n');
    }
  }

  console.log('⏳  Starting embedded MongoDB (first run downloads the engine, ~1 min)...');
  localMongo = await startLocalMongo();
  await connectDB(localMongo.uri, { timeoutMs: 20000 });
  return 'embedded';
}

/**
 * Email became optional (sign-up with just a mobile number). The original
 * unique `email_1` index treats a missing email as a value, so it would allow
 * only one such account; the schema now declares a partial index instead and
 * this drops the old one. Safe to run on every start.
 */
async function migrateUserIndexes() {
  const { User } = await import('./models/User.js');
  try {
    const indexes = await User.collection.indexes().catch(() => []);
    if (indexes.some((index) => index.name === 'email_1')) {
      await User.collection.dropIndex('email_1');
      console.log('🔧  Dropped the old users.email_1 index — email is optional now');
    }
    await User.createIndexes();
  } catch (error) {
    console.error('⚠️   Could not update the users indexes:', error.message);
  }
}

/** Populates the demo catalogue the first time an empty database is used. */
async function seedIfEmpty() {
  const { User } = await import('./models/User.js');
  if ((await User.countDocuments()) > 0) return;

  console.log('🌱  Empty database detected — seeding demo data...');
  const { seedDatabase } = await import('./seed/seed.js');
  await seedDatabase({ keepConnection: true });
}

const start = async () => {
  const mode = await connectWithFallback();
  await migrateUserIndexes();

  if (mode === 'embedded') await seedIfEmpty();

  const dbLabel =
    mode !== 'embedded'
      ? mongoTarget
      : localMongo?.persisted
        ? 'embedded MongoDB (./.mongo-data)'
        : 'embedded MongoDB (temporary — not persisted)';

  const server = app.listen(env.port, () => {
    console.log(`
╔══════════════════════════════════════════════════╗
║   RENDERWAYS TECHNOLOGY · API                    ║
╠══════════════════════════════════════════════════╣
║   Mode      ${env.nodeEnv.padEnd(37)}║
║   API       http://localhost:${String(env.port).padEnd(20)}║
║   Client    ${env.clientUrl.padEnd(37)}║
╚══════════════════════════════════════════════════╝

  Database   ${dbLabel}
${
  mode === 'embedded'
    ? `
  Sign in with:
    admin@renderways.in   / admin123    (admin)
    bala@renderways.in    / tech123     (technician)
    sumaiya@example.com   / demo123     (customer)
`
    : ''
}`);
  });

  // Account erases that stopped part-way are finished now and every hour.
  const sweepErasures = () =>
    finishPendingErasures().catch((error) => console.error('⚠️   Could not check pending account erases:', error.name));
  sweepErasures();
  setInterval(sweepErasures, 60 * 60 * 1000).unref();

  const shutdown = (signal) => async () => {
    console.log(`\n${signal} received — shutting down gracefully...`);
    // Requests already running (an account erase among them) get to finish,
    // within Docker's 10-second stop timeout.
    setTimeout(() => process.exit(0), 8000).unref();
    await new Promise((resolve) => server.close(resolve));
    if (localMongo) await localMongo.stop().catch(() => {});
    process.exit(0);
  };

  process.on('SIGINT', shutdown('SIGINT'));
  process.on('SIGTERM', shutdown('SIGTERM'));

  process.on('unhandledRejection', (reason) => {
    console.error('🔥 Unhandled rejection:', reason);
    server.close(() => process.exit(1));
  });
};

start().catch((error) => {
  console.error('❌  Failed to start the API:', error);
  process.exit(1);
});
