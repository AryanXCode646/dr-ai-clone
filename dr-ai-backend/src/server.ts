import mongoose from 'mongoose';
import { app } from './app';
import { config } from './config/env';
import { seedDatabase } from './seed/seed';

mongoose.connection.on('disconnected', () => {
  console.warn('⚠️ MongoDB connection lost. Persistence-backed endpoints will return 503 until reconnected.');
});

mongoose.connection.on('reconnected', () => {
  console.log('✅ MongoDB connection re-established.');
});

async function startServer() {
  try {
    await mongoose.connect(config.MONGODB_URI, {
      serverSelectionTimeoutMS: 5000,
    });
    console.log('✅ Connected to MongoDB database.');

    if (config.NODE_ENV !== 'production' && config.DEMO_MODE) {
      await seedDatabase();
    }
  } catch (error) {
    console.error('❌ Failed to connect to MongoDB:', error);
    if (config.NODE_ENV === 'production') {
      console.error('[FATAL] Production startup halted: MongoDB connection is required.');
      process.exit(1);
    }
    console.warn(
      '⚠️ Running in degraded non-production mode without MongoDB. Persistence endpoints will return 503 Service Unavailable.'
    );
  }

  const server = app.listen(config.PORT, () => {
    console.log(`🚀 Dr.AI Clinical Backend listening on http://localhost:${config.PORT}`);
    console.log(`🩺 Liveness: http://localhost:${config.PORT}/api/health | Readiness: http://localhost:${config.PORT}/api/health/ready`);
    console.log(`🔒 Security mode: ${config.NODE_ENV} | Demo mode: ${config.DEMO_MODE}`);
  });

  const shutdown = async (signal: string) => {
    console.log(`\n🛑 Received ${signal}. Shutting down gracefully...`);
    server.close(async () => {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.connection.close();
      }
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startServer();
