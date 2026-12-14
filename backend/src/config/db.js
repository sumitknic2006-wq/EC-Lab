import mongoose from 'mongoose';

/**
 * Validates that MONGODB_URI points strictly to a standalone local database
 * whenever NODE_ENV === 'test'.
 * Never logs or exposes connection strings, passwords, or query params.
 */
export function validateTestMongoUri(uri) {
  if (!uri || typeof uri !== 'string' || uri.trim() === '') {
    throw new Error('[ISOLATION VIOLATION] MONGODB_URI is required when NODE_ENV="test".');
  }

  if (uri.startsWith('mongodb+srv://')) {
    throw new Error(
      '[ISOLATION VIOLATION] Remote MongoDB Atlas SRV URI is prohibited in test mode. Only standalone local MongoDB is permitted.'
    );
  }

  if (!uri.startsWith('mongodb://')) {
    throw new Error(
      '[ISOLATION VIOLATION] Invalid MongoDB URI protocol. URI must start with "mongodb://".'
    );
  }

  let parsedUrl;
  try {
    const httpEquivalent = uri.replace(/^mongodb:\/\//, 'http://');
    parsedUrl = new URL(httpEquivalent);
  } catch (_err) {
    throw new Error('[ISOLATION VIOLATION] Malformed MONGODB_URI provided in test mode.');
  }

  const allowedHosts = new Set(['localhost', '127.0.0.1']);
  const hostnames = parsedUrl.host.split(',').map((h) => h.split(':')[0].toLowerCase());

  if (hostnames.length !== 1) {
    throw new Error(
      '[ISOLATION VIOLATION] Multiple MongoDB hosts are prohibited in test mode. Expected single local host.'
    );
  }

  const host = hostnames[0];
  if (!allowedHosts.has(host)) {
    throw new Error(
      `[ISOLATION VIOLATION] Non-local MongoDB host prohibited in test mode: "${host}". Only localhost or 127.0.0.1 is permitted.`
    );
  }

  // Validate port (default 27017 or standard numeric port)
  const port = parsedUrl.port ? parseInt(parsedUrl.port, 10) : 27017;
  if (!Number.isFinite(port) || port <= 0 || port > 65535) {
    throw new Error(`[ISOLATION VIOLATION] Invalid MongoDB port in test mode: "${parsedUrl.port}"`);
  }

  // Validate database name: must NOT be production or system database
  const dbName = (parsedUrl.pathname || '').replace(/^\/+/, '').split('?')[0].trim().toLowerCase();
  if (!dbName) {
    throw new Error('[ISOLATION VIOLATION] Test MONGODB_URI must specify an explicit database name.');
  }

  const prohibitedDbNames = new Set([
    'eclab',
    'ec-lab',
    'ec-lab-production',
    'production',
    'prod',
    'admin',
    'local',
    'config',
  ]);

  if (prohibitedDbNames.has(dbName)) {
    throw new Error(
      `[ISOLATION VIOLATION] Prohibited production/system database name in test mode: "${dbName}". Must use an isolated test database.`
    );
  }

  // When running Phase 7B.2A real-S3 test, require explicit test database name
  if (process.env.PHASE7B2A_REAL_S3_TEST === 'true' && !dbName.includes('test')) {
    throw new Error(
      `[ISOLATION VIOLATION] Phase 7B.2A real S3 test requires database name containing "test", got: "${dbName}"`
    );
  }
}

/**
 * Connect to MongoDB Atlas using Mongoose.
 * Reads the connection URI strictly from process.env.MONGODB_URI.
 */
export const connectDB = async () => {
  const uri = process.env.MONGODB_URI;

  if (!uri) {
    throw new Error('MONGODB_URI is not defined in environment variables');
  }

  // When running in test environment, strictly enforce fail-closed local database isolation
  if (process.env.NODE_ENV === 'test') {
    validateTestMongoUri(uri);
  }

  try {
    const conn = await mongoose.connect(uri);
    console.log(`MongoDB connected successfully to host: ${conn.connection.host}`);
    return conn;
  } catch (error) {
    console.error(`MongoDB connection error: ${error.message}`);
    throw error;
  }
};

/**
 * Promise that resolves with the native MongoClient from Mongoose once connected.
 * Compatible with connect-mongo clientPromise option without establishing redundant connection pools.
 */
export const clientPromise = new Promise((resolve) => {
  if (mongoose.connection.readyState === 1 && mongoose.connection.getClient()) {
    resolve(mongoose.connection.getClient());
  } else {
    mongoose.connection.once('open', () => {
      resolve(mongoose.connection.getClient());
    });
  }
});

export default connectDB;
