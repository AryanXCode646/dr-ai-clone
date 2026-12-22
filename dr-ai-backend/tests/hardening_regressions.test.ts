import request from 'supertest';
import { app } from '../src/app';
import User from '../src/models/User';
import Doctor from '../src/models/Doctor';
import Appointment from '../src/models/Appointment';
import { connectTestDb, closeTestDb, clearTestDb } from './setup';
import { resolveEmergencyConfig } from '../src/config/emergency';
import { ClinicalConversationService } from '../src/services/ClinicalConversationService';
import { seedDatabase } from '../src/seed/seed';
import { config } from '../src/config/env';

describe('Hardening Regressions: Emergency Localization, Logout Revocation & Seed Integrity', () => {
  beforeAll(async () => {
    await connectTestDb();
  });

  afterAll(async () => {
    await closeTestDb();
  });

  beforeEach(async () => {
    await clearTestDb();
  });

  describe('Priority 2: Emergency number localization', () => {
    const origRegion = process.env.EMERGENCY_REGION;

    afterEach(() => {
      if (origRegion === undefined) {
        delete process.env.EMERGENCY_REGION;
      } else {
        process.env.EMERGENCY_REGION = origRegion;
      }
    });

    test('India (IN) configuration resolves official emergency number 112', () => {
      const cfg = resolveEmergencyConfig('IN');
      expect(cfg.regionCode).toBe('IN');
      expect(cfg.primaryNumber).toBe('112');
      expect(cfg.instruction).toContain('112');
      expect(cfg.instruction).not.toContain('911');
      expect(cfg.verifiedSource).toContain('mha.gov.in');
    });

    test('Unknown or unset region does NOT invent a telephone number', () => {
      const unset = resolveEmergencyConfig('');
      expect(unset.primaryNumber).toBeNull();
      expect(unset.instruction).toContain('Contact your local emergency services immediately');
      expect(unset.instruction).not.toMatch(/\b(911|112|999)\b/);

      const unknown = resolveEmergencyConfig('ZZ');
      expect(unknown.primaryNumber).toBeNull();
      expect(unknown.instruction).not.toMatch(/\b(911|112|999)\b/);
    });

    test('Explicitly configured region (GB) uses its verified local number (999)', () => {
      const cfg = resolveEmergencyConfig('GB');
      expect(cfg.regionCode).toBe('GB');
      expect(cfg.primaryNumber).toBe('999');
      expect(cfg.instruction).toContain('999');
      expect(cfg.instruction).not.toContain('911');
    });

    test('AI-generated content cannot replace trusted emergency configuration', async () => {
      process.env.EMERGENCY_REGION = 'IN';
      const service = new ClinicalConversationService();
      service.setOpenAIClient({
        chat: {
          completions: {
            parse: async () => ({
              choices: [
                {
                  message: {
                    parsed: {
                      summary: 'Critical acute event detected by model.',
                      possibleConditions: [
                        {
                          name: 'Acute event',
                          description: 'Requires immediate emergency evaluation.',
                          urgency: 'Emergency',
                        },
                      ],
                      redFlags: ['Severe worsening'],
                      recommendedNextStep: 'Call 911 immediately!',
                      urgency: 'Emergency',
                    },
                  },
                },
              ],
            }),
          },
        },
      } as any);

      const res = await service.processMessage({ message: 'I feel strangely weak and dizzy today.' });
      expect(res.isEmergency).toBe(true);
      expect(res.recommendedNextStep).toContain('112');
      expect(res.recommendedNextStep).not.toContain('911');
    });

    test('Deterministic emergency detection works when provider fails', async () => {
      process.env.EMERGENCY_REGION = 'IN';
      const service = new ClinicalConversationService();
      service.setOpenAIClient({
        chat: {
          completions: {
            parse: async () => {
              throw new Error('Provider timeout');
            },
          },
        },
      } as any);

      const res = await service.processMessage({
        message: 'I have crushing chest pain and cannot breathe',
      });
      expect(res.isEmergency).toBe(true);
      expect(res.provenance).toBe('emergency_escalation');
      expect(res.recommendedNextStep).toContain('112');
      expect(res.recommendedNextStep).not.toContain('911');
    });

    test('Ordinary non-emergency message does not produce emergency warning', async () => {
      process.env.EMERGENCY_REGION = 'IN';
      const service = new ClinicalConversationService();
      service.setOpenAIClient(null);
      const res = await service.processMessage({ message: 'I have had a mild headache since morning.' });
      expect(res.isEmergency).toBe(false);
      expect(res.urgency).not.toBe('Emergency');
      expect(res.recommendedNextStep).not.toContain('112');
    });
  });

  describe('Priority 3: Server-side logout and JWT revocation', () => {
    test('POST /api/auth/logout revokes captured JWT while leaving other users unaffected', async () => {
      // 1. Create two synthetic users
      await User.create({
        name: 'Alice Session',
        email: 'alice.logout@test.local',
        password: 'Password123!',
        role: 'patient',
      });
      await User.create({
        name: 'Bob Session',
        email: 'bob.logout@test.local',
        password: 'Password123!',
        role: 'patient',
      });

      // 2. Authenticate both users and capture JWTs
      const aliceLogin = await request(app)
        .post('/api/auth/login')
        .send({ email: 'alice.logout@test.local', password: 'Password123!' });
      expect(aliceLogin.status).toBe(200);
      const aliceToken = aliceLogin.body.token;

      const bobLogin = await request(app)
        .post('/api/auth/login')
        .send({ email: 'bob.logout@test.local', password: 'Password123!' });
      expect(bobLogin.status).toBe(200);
      const bobToken = bobLogin.body.token;

      // 3. Confirm captured JWT works on protected endpoint
      const aliceMeBefore = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${aliceToken}`);
      expect(aliceMeBefore.status).toBe(200);

      // 4. Perform logout for Alice
      const logoutRes = await request(app)
        .post('/api/auth/logout')
        .set('Authorization', `Bearer ${aliceToken}`);
      expect(logoutRes.status).toBe(200);
      expect(logoutRes.body.sessionsRevoked).toBe(true);

      // 5-6. Reuse Alice's previously captured JWT -> must be rejected (401)
      const aliceMeAfter = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${aliceToken}`);
      expect(aliceMeAfter.status).toBe(401);

      // 7. New login for Alice produces a fresh valid token
      const aliceRelogin = await request(app)
        .post('/api/auth/login')
        .send({ email: 'alice.logout@test.local', password: 'Password123!' });
      expect(aliceRelogin.status).toBe(200);
      const aliceNewMe = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${aliceRelogin.body.token}`);
      expect(aliceNewMe.status).toBe(200);

      // 8. Bob's session is completely unaffected
      const bobMeAfter = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${bobToken}`);
      expect(bobMeAfter.status).toBe(200);
    });
  });

  describe('Priority 4: Seeded doctor appointment ownership integrity', () => {
    test('seedDatabase links Doctor.userId and Appointment.doctorAccountId idempotently', async () => {
      const prevDemo = config.DEMO_MODE;
      const prevEnv = config.NODE_ENV;
      (config as any).DEMO_MODE = true;
      (config as any).NODE_ENV = 'test';

      try {
        await seedDatabase();
        await seedDatabase(); // Verify idempotency

        const demoDoctor = await User.findOne({ email: 'dr.johnson@mediai.com' });
        expect(demoDoctor).not.toBeNull();

        const docProfile = await Doctor.findOne({ id: 'doc-1' });
        expect(docProfile?.userId?.toString()).toBe(demoDoctor!._id.toString());

        const seededApts = await Appointment.find({ doctorId: 'doc-1' });
        expect(seededApts.length).toBe(1);
        expect(seededApts[0].doctorAccountId?.toString()).toBe(demoDoctor!._id.toString());

        // Seeded doctor can access their own appointment
        const docLogin = await request(app)
          .post('/api/auth/login')
          .send({ email: 'dr.johnson@mediai.com', password: 'Password123!' });
        expect(docLogin.status).toBe(200);

        const ownAptRes = await request(app)
          .get(`/api/appointments/${seededApts[0]._id}`)
          .set('Authorization', `Bearer ${docLogin.body.token}`);
        expect(ownAptRes.status).toBe(200);

        // Unrelated doctor CANNOT access it (403)
        await User.create({
          name: 'Dr. Unrelated',
          email: 'unrelated.doc@test.local',
          password: 'Password123!',
          role: 'doctor',
        });
        const otherLogin = await request(app)
          .post('/api/auth/login')
          .send({ email: 'unrelated.doc@test.local', password: 'Password123!' });
        expect(otherLogin.status).toBe(200);

        const otherAptRes = await request(app)
          .get(`/api/appointments/${seededApts[0]._id}`)
          .set('Authorization', `Bearer ${otherLogin.body.token}`);
        expect(otherAptRes.status).toBe(403);
      } finally {
        (config as any).DEMO_MODE = prevDemo;
        (config as any).NODE_ENV = prevEnv;
      }
    });
  });
});
