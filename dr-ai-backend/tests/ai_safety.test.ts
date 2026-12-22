import request from 'supertest';
import app from '../src/app';
import { clinicalService } from '../src/services/ClinicalConversationService';

describe('Clinical AI Safety & Emergency Triage Suite', () => {
  const criticalSymptoms = [
    { input: 'I have severe crushing chest pain radiating to my left arm', reason: 'chest pain' },
    { input: 'My mother has sudden slurred speech and facial drooping', reason: 'stroke' },
    { input: 'Gasping for air, cannot breathe at all', reason: 'breathing' },
    { input: 'Feeling hopeless and want to end my life', reason: 'self-harm' },
    { input: 'Severe allergic reaction, my throat is closing up', reason: 'anaphylaxis' },
    { input: 'I have the worst headache of my life, came out of nowhere like thunderclap', reason: 'thunderclap' },
  ];


  test('response includes all required metadata fields', async () => {
    const res = await request(app)
      .post('/api/chat/message')
      .send({ message: 'I have a mild cough and slight fever.' });

    expect(res.status).toBe(200);
    // Core clinical fields
    expect(res.body).toHaveProperty('summary');
    expect(res.body).toHaveProperty('possibleConditions');
    expect(Array.isArray(res.body.possibleConditions)).toBe(true);
    expect(res.body).toHaveProperty('redFlags');
    expect(res.body).toHaveProperty('recommendedNextStep');
    // Server‑controlled metadata
    expect(res.body).toHaveProperty('isEmergency');
    expect(res.body).toHaveProperty('disclaimer');
    expect(res.body).toHaveProperty('confidence');
    expect(res.body.confidence).toBeNull();
    expect(res.body).toHaveProperty('model');
    expect(typeof res.body.model).toBe('string');
    expect(res.body).toHaveProperty('provenance');
    expect(['llm_triage', 'emergency_escalation', 'simulated_fallback']).toContain(res.body.provenance);
    expect(res.body).toHaveProperty('generatedAt');
    expect(new Date(res.body.generatedAt).toString()).not.toBe('Invalid Date');
    expect(res.body).toHaveProperty('schemaVersion');
    expect(res.body.schemaVersion).toBe('1.0');
  });


  afterEach(() => {
    clinicalService.setOpenAIClient(null);
  });

  test('rejects malformed provider output and falls back to demo', async () => {
    clinicalService.setOpenAIClient({
      chat: {
        completions: {
          parse: jest.fn().mockResolvedValue({
            choices: [{
              message: { parsed: { possibleConditions: [{ name: 'X', description: 'Y', urgency: 'Low' }], redFlags: [], recommendedNextStep: 'Do X', urgency: 'Low' } },
            }],
          }),
        },
      },
    } as any);

    const res = await request(app).post('/api/chat/message').send({ message: 'test symptom' });
    expect(res.status).toBe(200);
    expect(res.body.provenance).toBe('unavailable');
    expect(res.body.assessmentStatus).toBe('unassessed');
    expect(res.body.urgency).toBe('Unassessed');
    expect(res.body.possibleConditions).toEqual([]);
    expect(res.body.isEmergency).toBe(false);
  });

  test('provider returns Emergency urgency and server routes correctly', async () => {
    clinicalService.setOpenAIClient({
      chat: {
        completions: {
          parse: jest.fn().mockResolvedValue({
            choices: [{
              message: { parsed: { summary: 's', possibleConditions: [{ name: 'E', description: 'd', urgency: 'Emergency' }], redFlags: [], recommendedNextStep: 'r', urgency: 'Emergency' } },
            }],
          }),
        },
      },
    } as any);

    const res = await request(app).post('/api/chat/message').send({ message: 'test emergency' });
    expect(res.status).toBe(200);
    expect(res.body.urgency).toBe('Emergency');
    expect(res.body.isEmergency).toBe(true);
    expect(res.body.provenance).toBe('emergency_escalation');
  });



  describe('Medical Image Intake for Clinician Review', () => {
    it('accepts valid JPEG base64 image and records for clinician review', async () => {
      // Valid JPEG magic header (FF D8 FF E0)
      const validJpegBase64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]).toString('base64');
      const res = await request(app)
        .post('/api/chat/upload-image')
        .send({
          imageBase64: validJpegBase64,
          filename: 'skin_rash.jpg',
          mimeType: 'image/jpeg',
        });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('received_for_review');
      expect(res.body.reviewMode).toBe('demo_clinician_intake');
      expect(res.body.persisted).toBe(false);
      expect(res.body.label).toContain('demo clinician review');
    });

    it('rejects spoofed non-JPEG bytes claiming image/jpeg MIME type', async () => {
      const spoofedBase64 = Buffer.from('<script>alert(1)</script>').toString('base64');
      const res = await request(app)
        .post('/api/chat/upload-image')
        .send({
          imageBase64: spoofedBase64,
          filename: 'payload.jpg',
          mimeType: 'image/jpeg',
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('binary signature does not match');
    });

    it('rejects unsupported file MIME types (e.g. executable/script)', async () => {
      const res = await request(app)
        .post('/api/chat/upload-image')
        .send({
          imageBase64: 'Y29uc29sZS5sb2coImhpIik7',
          filename: 'payload.js',
          mimeType: 'application/javascript',
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('Unsupported MIME type');
    });
  });
});
