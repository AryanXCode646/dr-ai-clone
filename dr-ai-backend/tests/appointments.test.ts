import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app';
import User from '../src/models/User';
import Doctor from '../src/models/Doctor';
import Appointment from '../src/models/Appointment';
import { connectTestDb, closeTestDb, clearTestDb } from './setup';
import { config } from '../src/config/env';
import { SEED_DOCTORS } from '../src/seed/seed';

describe('Appointments Engine & Concurrency Suite', () => {
  let patientToken: string;
  let patientId: string;
  let doctorId = 'doc-1';

  const futureDate = (daysAhead: number): string =>
    new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  beforeAll(async () => {
    await connectTestDb();

    // Ensure seed doctor exists in DB
    for (const doc of SEED_DOCTORS) {
      await Doctor.findOneAndUpdate({ id: doc.id }, doc, { upsert: true });
    }
    await Appointment.init();

    const patient = new User({
      name: 'Verified Patient',
      email: 'verified.patient@example.com',
      password: 'Password123!',
      role: 'patient',
    });
    await patient.save();
    patientId = String(patient._id);
    patientToken = jwt.sign(
      { userId: patientId, email: patient.email, role: patient.role },
      config.JWT_SECRET,
      { algorithm: 'HS256', expiresIn: '1h' }
    );
  });

  afterAll(async () => {
    await closeTestDb();
  });

  beforeEach(async () => {
    await Appointment.deleteMany({});
  });

  it('books an appointment deriving authoritative identity server-side', async () => {
    const res = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({
        doctorId: 'doc-1',
        date: futureDate(10),
        time: '10:00 AM',
        type: 'video',
        reason: 'Persistent sinus pressure',
        // Malicious client attempting to inject fake patient info:
        patientName: 'Fake Injected Name',
        patientEmail: 'injected@hacker.com',
      });

    expect(res.status).toBe(201);
    expect(res.body).toHaveProperty('_id');
    expect(res.body.patient).toBe(patientId);
    // Verified: Server ignores client-supplied names and uses verified user profile
    expect(res.body.patientName).toBe('Verified Patient');
    expect(res.body.patientEmail).toBe('verified.patient@example.com');
    expect(res.body.status).toBe('scheduled');
    expect(res.body.meetingRoomId).toMatch(/^room-[0-9a-f]{16}$/);

    // Verify persisted directly in MongoDB
    const persisted = await Appointment.findById(res.body._id);
    expect(persisted).not.toBeNull();
    expect(persisted!.reason).toBe('Persistent sinus pressure');
  });

  it('prevents duplicate double-booking of the same doctor and time slot', async () => {
    // First booking succeeds
    const firstRes = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({
        doctorId: 'doc-1',
        date: futureDate(12),
        time: '3:00 PM',
        type: 'video',
        reason: 'First consultation',
      });
    expect(firstRes.status).toBe(201);

    // Second booking at exact same slot must be rejected with 409 Conflict
    const secondRes = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({
        doctorId: 'doc-1',
        date: futureDate(12),
        time: '3:00 PM',
        type: 'video',
        reason: 'Conflicting consultation',
      });

    expect(secondRes.status).toBe(409);
    expect(secondRes.body.message).toContain('already has a confirmed booking');
  });

  it('enforces legal state transitions and rejects invalid state transitions', async () => {
    const bookRes = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({
        doctorId: 'doc-1',
        date: futureDate(14),
        time: '11:00 AM',
        reason: 'Transition check',
      });

    const aptId = bookRes.body._id;

    // 1. Legal transition: scheduled -> cancelled
    const cancelRes = await request(app)
      .post(`/api/appointments/${aptId}/cancel`)
      .set('Authorization', `Bearer ${patientToken}`)
      .send({ reason: 'Need to reschedule' });

    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.appointment.status).toBe('cancelled');
    expect(cancelRes.body.appointment.cancellationReason).toBe('Need to reschedule');

    // 2. Illegal transition: cancelled -> cancelled again or cancelled -> completed
    const reCancelRes = await request(app)
      .post(`/api/appointments/${aptId}/cancel`)
      .set('Authorization', `Bearer ${patientToken}`)
      .send({ reason: 'Attempt duplicate cancel' });

    expect(reCancelRes.status).toBe(400);
    expect(reCancelRes.body.message).toContain('Cannot cancel appointment with current status');
  });

  it('handles simultaneous booking requests safely so exactly one succeeds and the other gets 409', async () => {
    const slot = {
      doctorId: 'doc-1',
      date: futureDate(16),
      time: '2:00 PM',
      type: 'video',
      reason: 'Simultaneous booking race check',
    };

    const [resA, resB] = await Promise.all([
      request(app).post('/api/appointments').set('Authorization', `Bearer ${patientToken}`).send(slot),
      request(app).post('/api/appointments').set('Authorization', `Bearer ${patientToken}`).send(slot),
    ]);

    const statuses = [resA.status, resB.status].sort();
    expect(statuses).toEqual([201, 409]);
  });

  it('allows rebooking the same slot after an appointment has been cancelled', async () => {
    // 1. Initial booking
    const bookRes = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({
        doctorId: 'doc-1',
        date: futureDate(18),
        time: '4:00 PM',
        type: 'video',
        reason: 'Initial consultation',
      });
    expect(bookRes.status).toBe(201);
    const aptId = bookRes.body._id;

    // 2. Cancel the appointment
    const cancelRes = await request(app)
      .post(`/api/appointments/${aptId}/cancel`)
      .set('Authorization', `Bearer ${patientToken}`)
      .send({ reason: 'Need to cancel' });
    expect(cancelRes.status).toBe(200);

    // 3. Rebook exact same slot - must succeed (201)
    const rebookRes = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({
        doctorId: 'doc-1',
        date: futureDate(18),
        time: '4:00 PM',
        type: 'video',
        reason: 'Rebooked consultation after prior cancellation',
      });
    expect(rebookRes.status).toBe(201);
    expect(rebookRes.body.status).toBe('scheduled');
  });

  it('blocks unauthorized users and patients from modifying appointment clinical states', async () => {
    const bookRes = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({
        doctorId: 'doc-1',
        date: futureDate(20),
        time: '1:00 PM',
        type: 'video',
        reason: 'State transition authorization test',
      });
    expect(bookRes.status).toBe(201);
    const aptId = bookRes.body._id;

    // Patient cannot transition to in_progress or completed
    const patientTransitionRes = await request(app)
      .post(`/api/appointments/${aptId}/transition`)
      .set('Authorization', `Bearer ${patientToken}`)
      .send({ status: 'in_progress' });
    expect(patientTransitionRes.status).toBe(403);
    expect(patientTransitionRes.body.message).toContain('Patients cannot advance appointment clinical states');
  });

  it('rejects invalid dates, invalid times, and appointments in the past', async () => {
    const invalidDateRes = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({
        doctorId: 'doc-1',
        date: 'not-a-valid-date',
        time: '2:00 PM',
        reason: 'Invalid date check',
      });
    expect(invalidDateRes.status).toBe(400);

    const invalidTimeRes = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({
        doctorId: 'doc-1',
        date: futureDate(5),
        time: '99:99 XM',
        reason: 'Invalid time check',
      });
    expect(invalidTimeRes.status).toBe(400);

    const pastRes = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({
        doctorId: 'doc-1',
        date: '2020-01-15',
        time: '10:00 AM',
        reason: 'Past date check',
      });
    expect(pastRes.status).toBe(400);
    expect(pastRes.body.message).toContain('past');
  });

  it('prevents overlapping appointments within the same 30-minute window', async () => {
    const day = futureDate(22);
    const first = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({
        doctorId: 'doc-1',
        date: day,
        time: '2:00 PM',
        reason: 'Initial 30-min slot',
      });
    expect(first.status).toBe(201);

    const overlap = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({
        doctorId: 'doc-1',
        date: day,
        time: '2:15 PM',
        reason: 'Overlapping slot',
      });
    expect(overlap.status).toBe(409);
  });

  it('resolves concurrent overlapping bookings with different start times (10:00 and 10:15) across different patients so exactly one wins', async () => {
    const patientB = new User({
      name: 'Second Patient',
      email: 'second.patient@example.com',
      password: 'Password123!',
      role: 'patient',
    });
    await patientB.save();
    const patientBToken = jwt.sign(
      { userId: String(patientB._id), email: patientB.email, role: patientB.role },
      config.JWT_SECRET,
      { algorithm: 'HS256', expiresIn: '1h' }
    );

    const day = futureDate(25);
    const [resA, resB] = await Promise.all([
      request(app)
        .post('/api/appointments')
        .set('Authorization', `Bearer ${patientToken}`)
        .send({
          doctorId: 'doc-1',
          date: day,
          time: '10:00 AM',
          type: 'video',
          reason: 'Concurrent overlap slot A (10:00-10:30)',
        }),
      request(app)
        .post('/api/appointments')
        .set('Authorization', `Bearer ${patientBToken}`)
        .send({
          doctorId: 'doc-1',
          date: day,
          time: '10:15 AM',
          type: 'video',
          reason: 'Concurrent overlap slot B (10:15-10:45)',
        }),
    ]);

    const statuses = [resA.status, resB.status].sort();
    expect(statuses).toEqual([201, 409]);

    // Verify persisted invariant: exactly 1 active appointment exists for doc-1 on that day
    const activeCount = await Appointment.countDocuments({
      doctorId: 'doc-1',
      status: { $in: ['scheduled', 'confirmed', 'in_progress'] },
    });
    expect(activeCount).toBe(1);

    // Winner can be cancelled, allowing legitimate rebooking of the overlapping slot
    const winner = resA.status === 201 ? resA.body : resB.body;
    const winnerToken = resA.status === 201 ? patientToken : patientBToken;
    const cancelRes = await request(app)
      .post(`/api/appointments/${winner._id}/cancel`)
      .set('Authorization', `Bearer ${winnerToken}`)
      .send({ reason: 'Rescheduling' });
    expect(cancelRes.status).toBe(200);

    const rebookRes = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${patientBToken}`)
      .send({
        doctorId: 'doc-1',
        date: day,
        time: '10:15 AM',
        type: 'video',
        reason: 'Legitimate rebook after cancellation',
      });
    expect(rebookRes.status).toBe(201);
  });

  it('enforces atomic slot-bucket isolation under concurrent burst, same-patient cross-doctor overlap, and allows back-to-back slots', async () => {
    const day = futureDate(28);

    // 1. High-concurrency burst: 6 simultaneous overlapping requests (10:00 & 10:15) for doc-1
    const burstPatients = await Promise.all(
      Array.from({ length: 6 }, async (_, idx) => {
        const u = new User({
          name: `Burst Patient ${idx}`,
          email: `burst.patient.${idx}.${Date.now()}@example.com`,
          password: 'Password123!',
          role: 'patient',
        });
        await u.save();
        return jwt.sign(
          { userId: String(u._id), email: u.email, role: u.role },
          config.JWT_SECRET,
          { algorithm: 'HS256', expiresIn: '1h' }
        );
      })
    );

    const burstResponses = await Promise.all(
      burstPatients.map((token, idx) =>
        request(app)
          .post('/api/appointments')
          .set('Authorization', `Bearer ${token}`)
          .send({
            doctorId: 'doc-1',
            date: day,
            time: idx % 2 === 0 ? '10:00 AM' : '10:15 AM',
            type: 'video',
            reason: `Burst overlap ${idx}`,
          })
      )
    );

    const burstStatuses = burstResponses.map((r) => r.status).sort();
    expect(burstStatuses).toEqual([201, 409, 409, 409, 409, 409]);

    const activeForDoc1 = await Appointment.countDocuments({
      doctorId: 'doc-1',
      status: { $in: ['scheduled', 'confirmed', 'in_progress'] },
    });
    expect(activeForDoc1).toBe(1);

    // 2. Same patient cannot book overlapping slots (2:00 PM & 2:15 PM) across different doctors concurrently
    const [samePatA, samePatB] = await Promise.all([
      request(app)
        .post('/api/appointments')
        .set('Authorization', `Bearer ${patientToken}`)
        .send({
          doctorId: 'doc-2',
          date: day,
          time: '2:00 PM',
          type: 'video',
          reason: 'Patient overlap doc-2',
        }),
      request(app)
        .post('/api/appointments')
        .set('Authorization', `Bearer ${patientToken}`)
        .send({
          doctorId: 'doc-3',
          date: day,
          time: '2:15 PM',
          type: 'video',
          reason: 'Patient overlap doc-3',
        }),
    ]);
    expect([samePatA.status, samePatB.status].sort()).toEqual([201, 409]);

    // 3. Back-to-back non-overlapping slots (10:30 AM right after 10:00-10:30 AM) must be allowed
    const backToBack = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${burstPatients[1]}`)
      .send({
        doctorId: 'doc-1',
        date: day,
        time: '10:30 AM',
        type: 'video',
        reason: 'Back-to-back adjacent slot',
      });
    expect(backToBack.status).toBe(201);
  });
});
