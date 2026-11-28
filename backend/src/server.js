import dotenv from 'dotenv';

// Load environment variables before initializing database and app
dotenv.config();

import app from './app.js';
import connectDB from './config/db.js';
import { validateStorageConfig } from './services/s3StorageService.js';

const isTestEnv = process.env.NODE_ENV === 'test';
const isRealS3Test = isTestEnv && process.env.PHASE7B2A_REAL_S3_TEST === 'true';

const DEFAULT_PORT = isRealS3Test ? 5098 : (isTestEnv ? 5099 : 5001);
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : DEFAULT_PORT;
const HOST = isTestEnv ? '127.0.0.1' : undefined;

const startServer = async () => {
  try {
    // In production, validate S3 storage configuration before accepting requests
    if (process.env.NODE_ENV === 'production') {
      const storageConfig = validateStorageConfig();
      if (!storageConfig.valid) {
        throw new Error(`In production, ${storageConfig.error}`);
      }
    }

    // In test environment, enforce strict storage isolation
    if (isTestEnv) {
      if (isRealS3Test) {
        // Mode 3: Real S3 Isolated Testing
        if (process.env.AWS_S3_MOCK === 'true') {
          throw new Error(
            '[ISOLATION VIOLATION] Phase 7B.2A real-S3 test server requires AWS_S3_MOCK="false".'
          );
        }
        const storageConfig = validateStorageConfig();
        if (!storageConfig.valid || storageConfig.mode !== 's3') {
          throw new Error(
            `[ISOLATION VIOLATION] Phase 7B.2A requires valid real S3 configuration: ${storageConfig.error}`
          );
        }
      } else {
        // Mode 2: Mock S3 Offline Testing
        if (process.env.AWS_S3_MOCK !== 'true') {
          throw new Error(
            '[ISOLATION VIOLATION] Test server requires AWS_S3_MOCK="true". Real AWS S3 storage is prohibited in test mode.'
          );
        }
      }
    }

    // Connect to MongoDB before accepting incoming requests (validates local URI in test mode)
    await connectDB();

    const server = HOST
      ? app.listen(PORT, HOST, () => {
          console.log(`EC LAB isolated test server is running on ${HOST}:${PORT}`);
        })
      : app.listen(PORT, () => {
          console.log(`EC LAB server is running on port ${PORT}`);
        });

    // Graceful error handling for server startup failures
    server.on('error', (error) => {
      if (error.syscall !== 'listen') {
        console.error('Server encountered an error:', error);
        process.exit(1);
      }

      switch (error.code) {
        case 'EACCES':
          console.error(`Port ${PORT} requires elevated privileges.`);
          process.exit(1);
          break;
        case 'EADDRINUSE':
          console.error(`Port ${PORT} is already in use.`);
          process.exit(1);
          break;
        default:
          console.error('Server failed to start:', error.message);
          process.exit(1);
      }
    });
  } catch (error) {
    console.error('Server initialization failed:', error.message);
    process.exit(1);
  }
};

startServer();
