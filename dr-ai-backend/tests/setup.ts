import * as os from 'node:os';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

let mongoServer: MongoMemoryServer | undefined;

export async function connectTestDb(): Promise<void> {
  const server = await MongoMemoryServer.create();
  mongoServer = server;
  const uri = server.getUri();
  try {
    // Workaround for MongoDB Node.js driver NODE-7832 in Jest VM environments
    // where dynamic import('os') is unavailable during client metadata handshake.
    await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 5000,
      runtimeAdapters: {
        os,
      },
    });
  } catch (err) {
    await mongoose.connection.close().catch(() => undefined);
    await server.stop().catch(() => undefined);
    mongoServer = undefined;
    throw err;
  }
}

export async function closeTestDb(): Promise<void> {
  const server = mongoServer;
  mongoServer = undefined;
  try {
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
    }
  } finally {
    try {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.connection.close();
      }
    } finally {
      if (server) {
        await server.stop();
      }
    }
  }
}

export async function clearTestDb(): Promise<void> {
  const collections = mongoose.connection.collections;
  for (const key in collections) {
    await collections[key].deleteMany({});
  }
}
