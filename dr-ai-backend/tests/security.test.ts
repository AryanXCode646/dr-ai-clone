import request from 'supertest';
import app from '../src/app';
import { sanitizeInput, validateSafeParam, isSafePath } from '../src/middleware/sanitize';
import { validateConfig } from '../src/config/env';

describe('Production Security Infrastructure Suite', () => {
  describe('1. XSS Injection Sanitization (Production Code)', () => {
    const xssVectors = [
      '<script>alert("xss")</script>',
      '<img src=x onerror=alert(1)>',
      '"><svg onload=alert(document.cookie)>',
      'javascript:/*--></title></style></textarea></script><svg/onload=alert(1)>',
      '<iframe src="javascript:alert(`XSS`)"></iframe>',
      '"><script src=data:text/javascript,alert(1)></script>',
      '<body onload=alert(/XSS/)>',
      '<input onfocus=alert(1) autofocus>',
    ];

    test.each(xssVectors)('neutralizes XSS vector via sanitizeInput: %s', (payload) => {
      const sanitized = sanitizeInput(payload);
      expect(sanitized).not.toContain('<script>');
      expect(sanitized).not.toContain('<img');
      expect(sanitized).not.toContain('<svg');
      expect(sanitized).not.toContain('<iframe');
      expect(sanitized).not.toContain('<body');
    });
  });

  describe('2. Query Injection & Parameter Validation (Production Code)', () => {
    const maliciousParams = [
      { $gt: '' },
      { $where: 'this.password.length > 0' },
      { $ne: null },
      { $regex: '.*' },
      "admin' --",
      "' OR '1'='1",
      "' UNION SELECT null, username, password FROM users --",
      "'; DROP TABLE users; --",
    ];

    test.each(maliciousParams)('rejects non-string or tainted query parameter: %p', (param) => {
      const isSafe = validateSafeParam(param);
      expect(isSafe).toBe(false);
    });

    it('rejects NoSQL operator injection in HTTP request body', async () => {
      const res = await request(app)
        .post('/api/auth/login')
        .send({
          email: { $gt: '' }, // NoSQL operator injection
          password: 'Password123!',
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('prohibited query operator detected');
    });
  });

  describe('3. Path Traversal Shield (Production Code)', () => {
    const traversalPayloads = [
      '../../../../etc/passwd',
      '..\\..\\..\\windows\\system32\\config\\sam',
      '%2e%2e%2f%2e%2e%2fetc%2fpasswd',
      '....//....//etc/shadow',
      '/etc/hosts\0.jpg',
    ];

    test.each(traversalPayloads)('blocks directory traversal attempt: %s', (filepath) => {
      expect(isSafePath(filepath)).toBe(false);
    });

    it('allows valid safe filenames', () => {
      expect(isSafePath('profile_photo.png')).toBe(true);
      expect(isSafePath('document-2024.pdf')).toBe(true);
    });
  });

  describe('4. Environment & Insecure Secret Fallback Protection', () => {
    const originalEnv = process.env;

    afterEach(() => {
      process.env = { ...originalEnv };
    });

    it('fails startup in production mode when JWT_SECRET is missing', () => {
      process.env.NODE_ENV = 'production';
      delete process.env.JWT_SECRET;

      expect(() => validateConfig()).toThrow(/Production startup halted: JWT_SECRET environment variable is required/);
    });

    it('fails startup in production mode when JWT_SECRET is a known insecure default', () => {
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = 'your-secret-key';

      expect(() => validateConfig()).toThrow(/insecure placeholder/);
    });

    it('fails startup in production mode when JWT_SECRET is too short (< 32 chars)', () => {
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = 'short-secret';

      expect(() => validateConfig()).toThrow(/at least 32 characters/);
    });

    it('fails startup in production mode when DEMO_MODE is enabled', () => {
      process.env.NODE_ENV = 'production';
      process.env.DEMO_MODE = 'true';
      process.env.JWT_SECRET = 'a-very-strong-production-cryptographic-secret-key-32chars!';
      process.env.MONGODB_URI = 'mongodb://localhost:27017/dr-ai';

      expect(() => validateConfig()).toThrow(/DEMO_MODE cannot be enabled in production/);
    });

    it('fails startup in production mode when MONGODB_URI is missing', () => {
      process.env.NODE_ENV = 'production';
      delete process.env.DEMO_MODE;
      process.env.JWT_SECRET = 'a-very-strong-production-cryptographic-secret-key-32chars!';
      delete process.env.MONGODB_URI;

      expect(() => validateConfig()).toThrow(/MONGODB_URI environment variable is required/);
    });

    it('succeeds in production mode with strong 32+ char secret', () => {
      process.env.NODE_ENV = 'production';
      delete process.env.DEMO_MODE;
      process.env.JWT_SECRET = 'a-very-strong-production-cryptographic-secret-key-32chars!';
      process.env.MONGODB_URI = 'mongodb://localhost:27017/dr-ai';

      const cfg = validateConfig();
      expect(cfg.JWT_SECRET).toBe('a-very-strong-production-cryptographic-secret-key-32chars!');
      expect(cfg.DEMO_MODE).toBe(false);
    });
  });

  describe('5. Error Handling & Information Leakage Shield', () => {
    it('returns structured safe error payload without leaking stack traces', async () => {
      const res = await request(app).get('/api/non-existent-endpoint-test-404');

      expect(res.status).toBe(404);
      expect(res.body).toHaveProperty('error');
      expect(res.body).toHaveProperty('message');
      expect(res.body.stack).toBeUndefined();
    });
  });

  describe('6. Security Headers, Readiness, and Availability', () => {
    it('sets Helmet security headers on API responses', async () => {
      const res = await request(app).get('/api/health');
      expect(res.status).toBe(200);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    });

    it('reports 503 not_ready on /api/health/ready and /api/auth/login when database is disconnected', async () => {
      const readyRes = await request(app).get('/api/health/ready');
      expect(readyRes.status).toBe(503);
      expect(readyRes.body.status).toBe('not_ready');
      expect(readyRes.body.database).toBe('disconnected');

      const loginRes = await request(app)
        .post('/api/auth/login')
        .send({ email: 'test@example.com', password: 'Password123!' });
      expect(loginRes.status).toBe(503);
      expect(loginRes.body.message).toContain('Database persistence is currently unavailable');
    });
  });
});
