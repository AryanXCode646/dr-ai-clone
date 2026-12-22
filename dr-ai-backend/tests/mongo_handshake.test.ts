import mongoose from 'mongoose';
import { connectTestDb, closeTestDb } from './setup';

describe('MongoDB NODE-7832 Jest Handshake Regression Suite', () => {
  afterEach(async () => {
    await closeTestDb();
  });

  it('connects via Mongoose with runtimeAdapters.os inside Jest and executes a real DB command', async () => {
    await connectTestDb();
    expect(mongoose.connection.readyState).toBe(1);

    const db = mongoose.connection.db;
    expect(db).toBeDefined();
    const ping = await db!.admin().ping();
    expect(ping).toEqual({ ok: 1 });
  });
});
