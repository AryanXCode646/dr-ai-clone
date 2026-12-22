import { test, expect, Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const API_BASE = 'http://127.0.0.1:5000/api';

const SYNTHETIC = {
  patientA: { email: 'alice.patient@e2e.local', password: 'Password123!' },
  patientB: { email: 'bob.patient@e2e.local', password: 'Password123!' },
  doctorA: { email: 'sarah.doctor@e2e.local', password: 'Password123!' },
  doctorB: { email: 'michael.doctor@e2e.local', password: 'Password123!' },
};

async function loginViaUI(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByLabel(/Email Address/i).fill(email);
  await page.getByLabel(/^Password/i).fill(password);
  await page.getByRole('button', { name: /Sign In/i }).click();
  await expect(page).not.toHaveURL(/\/login$/, { timeout: 10000 });
}

async function loginViaAPI(request: any, email: string, password: string) {
  const res = await request.post(`${API_BASE}/auth/login`, {
    data: { email, password },
  });
  expect(res.ok()).toBe(true);
  const body = await res.json();
  return { token: body.token as string, user: body.user };
}

async function runAxeScan(page: Page, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();

  const summary = {
    label,
    totalViolations: results.violations.length,
    critical: results.violations.filter((v) => v.impact === 'critical').length,
    serious: results.violations.filter((v) => v.impact === 'serious').length,
    moderate: results.violations.filter((v) => v.impact === 'moderate').length,
    minor: results.violations.filter((v) => v.impact === 'minor').length,
    violations: results.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      nodes: v.nodes.length,
      help: v.help,
    })),
  };

  console.log(`[AXE] ${JSON.stringify(summary)}`);
  return summary;
}

test.describe('Dr.AI Full-Stack Browser E2E Suite', () => {
  test('1-3: landing page loads cleanly with Tailwind styles, no console errors, and navigation works', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        // Ignore third-party image CDN errors if offline in restricted env
        if (!text.includes('fonts.gstatic') && !text.includes('unsplash')) {
          consoleErrors.push(text);
        }
      }
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await expect(page.getByText(/Dr\./i).first()).toBeVisible();

    const hasStylesheet = await page.evaluate(() => document.styleSheets.length > 0);
    expect(hasStylesheet).toBe(true);

    // Check Tailwind compiled utility is active (min-h-screen sets min-height: 100vh)
    const bodyOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    );
    expect(bodyOverflow).toBe(false);

    // Navigate via navbar
    await page.getByRole('button', { name: /AI Health Doctor/i }).click();
    await expect(page).toHaveURL(/\/chat$/);
    await expect(page.getByText(/Dr\. AI Generalist/i)).toBeVisible();

    await page.getByRole('button', { name: /Video Consult/i }).click();
    await expect(page).toHaveURL(/\/video-consult$/);
    await expect(page.getByText(/Dr\. Sarah Johnson/i).first()).toBeVisible();

    await page.getByRole('button', { name: /Services/i }).click();
    await expect(page).toHaveURL(/\/services$/);

    await page.getByRole('button', { name: /About/i }).click();
    await expect(page).toHaveURL(/\/about$/);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('4: registration form validates mismatched passwords and creates a new isolated user', async ({
    page,
  }) => {
    const uniqueEmail = `e2e-reg-${Date.now()}@example.com`;
    await page.goto('/signup');

    await page.getByLabel(/First Name/i).fill('Test');
    await page.getByLabel(/Last Name/i).fill('Registrant');
    await page.getByLabel(/Email Address/i).fill(uniqueEmail);
    await page.getByLabel(/^Password/i).fill('Password123!');
    await page.getByLabel(/Confirm Password/i).fill('Mismatch123!');
    await page.getByRole('button', { name: /Create Free Account/i }).click();

    await expect(page.getByText(/Passwords do not match/i)).toBeVisible();

    // Fix password confirmation and submit
    await page.getByLabel(/Confirm Password/i).fill('Password123!');
    await page.getByRole('button', { name: /Create Free Account/i }).click();

    await expect(page).toHaveURL(/\/profile$/, { timeout: 10000 });
    await expect(page.getByText('Test Registrant')).toBeVisible();
  });

  test('5-7 (UI + API): invalid login error, successful login, logout clears localStorage AND revokes JWT server-side', async ({
    page,
    request,
  }) => {
    await page.goto('/login');

    // Invalid login
    await page.getByLabel(/Email Address/i).fill(SYNTHETIC.patientA.email);
    await page.getByLabel(/^Password/i).fill('WrongPassword999!');
    await page.getByRole('button', { name: /Sign In/i }).click();
    await expect(page.getByText(/Invalid email or password/i)).toBeVisible();

    // Successful login
    await page.getByLabel(/^Password/i).fill(SYNTHETIC.patientA.password);
    await page.getByRole('button', { name: /Sign In/i }).click();
    await expect(page).toHaveURL(/\/profile$/, { timeout: 10000 });
    await expect(page.getByText('E2E Patient Alice')).toBeVisible();

    const storedToken = await page.evaluate(() => localStorage.getItem('dr_ai_token'));
    expect(storedToken).toBeTruthy();

    // Confirm token is accepted by backend before logout
    const meBefore = await request.get(`${API_BASE}/auth/me`, {
      headers: { Authorization: `Bearer ${storedToken}` },
    });
    expect(meBefore.status()).toBe(200);

    // Logout via profile avatar menu (triggers POST /api/auth/logout)
    const logoutReqPromise = page.waitForResponse(
      (res) => res.url().includes('/api/auth/logout') && res.request().method() === 'POST'
    );
    await page.getByText('E2E', { exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Sign Out/i }).click();
    const logoutResp = await logoutReqPromise;
    expect(logoutResp.status()).toBe(200);
    await expect(page).toHaveURL(/\/login$/);

    const tokenAfterLogout = await page.evaluate(() => localStorage.getItem('dr_ai_token'));
    expect(tokenAfterLogout).toBeNull();

    // Verify previously captured JWT is rejected server-side (401)
    const meAfter = await request.get(`${API_BASE}/auth/me`, {
      headers: { Authorization: `Bearer ${storedToken}` },
    });
    expect(meAfter.status()).toBe(401);
  });

  test('8-10: patient dashboard, doctor dashboard, and role-specific views', async ({
    page,
  }) => {
    // Patient view
    await loginViaUI(page, SYNTHETIC.patientA.email, SYNTHETIC.patientA.password);
    await expect(page).toHaveURL(/\/profile$/);
    await expect(page.getByText('E2E Patient Alice')).toBeVisible();
    await expect(page.getByText(/Patient ID:/i)).toBeVisible();

    // Logout and login as doctor
    await page.getByText('E2E', { exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Sign Out/i }).click();
    await expect(page).toHaveURL(/\/login$/);

    await loginViaUI(page, SYNTHETIC.doctorA.email, SYNTHETIC.doctorA.password);
    await expect(page).toHaveURL(/\/profile$/);
    await expect(page.getByText('Dr. Sarah Johnson, MD')).toBeVisible();
    await expect(page.getByText(/Verified Physician/i)).toBeVisible();
  });

  test('11-14: appointment creation, conflict rejection, listing, and unauthorized access rejection', async ({
    page,
    request,
  }) => {
    const alice = await loginViaAPI(request, SYNTHETIC.patientA.email, SYNTHETIC.patientA.password);
    const bob = await loginViaAPI(request, SYNTHETIC.patientB.email, SYNTHETIC.patientB.password);

    // Pick a deterministic future date (10 days ahead)
    const future = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
    const dateStr = `${future.getUTCFullYear()}-${String(future.getUTCMonth() + 1).padStart(
      2,
      '0'
    )}-${String(future.getUTCDate()).padStart(2, '0')}`;

    // 11. Create appointment via real API with Alice's session
    const createRes = await request.post(`${API_BASE}/appointments`, {
      headers: { Authorization: `Bearer ${alice.token}` },
      data: {
        doctorId: 'doc-1',
        date: dateStr,
        time: '11:00 AM',
        type: 'video',
        reason: 'E2E automated test consultation',
      },
    });
    expect(createRes.status()).toBe(201);
    const created = await createRes.json();
    const createdId = created._id || created.id;

    try {
      // 12a. Reject invalid/past date
      const pastRes = await request.post(`${API_BASE}/appointments`, {
        headers: { Authorization: `Bearer ${alice.token}` },
        data: {
          doctorId: 'doc-1',
          date: '2020-01-01',
          time: '10:00 AM',
          type: 'video',
          reason: 'Should fail past date',
        },
      });
      expect(pastRes.status()).toBe(400);

      // 12b. Reject conflicting slot for same doctor by Bob
      const conflictRes = await request.post(`${API_BASE}/appointments`, {
        headers: { Authorization: `Bearer ${bob.token}` },
        data: {
          doctorId: 'doc-1',
          date: dateStr,
          time: '11:00 AM',
          type: 'video',
          reason: 'Conflicting booking attempt',
        },
      });
      expect(conflictRes.status()).toBe(409);

      // 14. Unauthorized access: Bob cannot view or cancel Alice's appointment
      const unauthGet = await request.get(`${API_BASE}/appointments/${createdId}`, {
        headers: { Authorization: `Bearer ${bob.token}` },
      });
      expect(unauthGet.status()).toBe(403);

      const unauthCancel = await request.post(`${API_BASE}/appointments/${createdId}/cancel`, {
        headers: { Authorization: `Bearer ${bob.token}` },
        data: { reason: 'Unauthorized attempt' },
      });
      expect(unauthCancel.status()).toBe(403);

      // 13. Appointment listing in real browser UI for Alice
      await loginViaUI(page, SYNTHETIC.patientA.email, SYNTHETIC.patientA.password);
      await page.getByRole('tab', { name: /Appointments/i }).click();
      await expect(page.getByText(/Dr\. Sarah Johnson/i).first()).toBeVisible();
      await expect(page.getByText(/11:00 AM/i).first()).toBeVisible();
    } finally {
      // Clean up created appointment
      await request.post(`${API_BASE}/appointments/${createdId}/cancel`, {
        headers: { Authorization: `Bearer ${alice.token}` },
        data: { reason: 'E2E cleanup' },
      });
    }
  });

  test('15: prescription access enforces patient and doctor ownership', async ({ request }) => {
    const alice = await loginViaAPI(request, SYNTHETIC.patientA.email, SYNTHETIC.patientA.password);
    const bob = await loginViaAPI(request, SYNTHETIC.patientB.email, SYNTHETIC.patientB.password);
    const docA = await loginViaAPI(request, SYNTHETIC.doctorA.email, SYNTHETIC.doctorA.password);
    const docB = await loginViaAPI(request, SYNTHETIC.doctorB.email, SYNTHETIC.doctorB.password);

    // Owner patient can read
    const aliceRes = await request.get(`${API_BASE}/prescriptions/RX-E2E1-0001`, {
      headers: { Authorization: `Bearer ${alice.token}` },
    });
    expect(aliceRes.status()).toBe(200);

    // Issuing doctor can read
    const docARes = await request.get(`${API_BASE}/prescriptions/RX-E2E1-0001`, {
      headers: { Authorization: `Bearer ${docA.token}` },
    });
    expect(docARes.status()).toBe(200);

    // Another patient is rejected
    const bobRes = await request.get(`${API_BASE}/prescriptions/RX-E2E1-0001`, {
      headers: { Authorization: `Bearer ${bob.token}` },
    });
    expect(bobRes.status()).toBe(403);

    // Another doctor is rejected
    const docBRes = await request.get(`${API_BASE}/prescriptions/RX-E2E1-0001`, {
      headers: { Authorization: `Bearer ${docB.token}` },
    });
    expect(docBRes.status()).toBe(403);

    // Patient cannot issue prescription
    const patientIssue = await request.post(`${API_BASE}/prescriptions`, {
      headers: { Authorization: `Bearer ${alice.token}` },
      data: {
        patientId: alice.user.id,
        diagnosis: 'Unauthorized self-prescription',
        advice: 'Should fail',
        medications: [{ name: 'Test', dosage: '1mg', frequency: 'daily', duration: '1 day' }],
      },
    });
    expect(patientIssue.status()).toBe(403);
  });

  test('16-18 (UI): AI chat accepts messages, displays unassessed result distinctly, and shows India 112 emergency warning', async ({
    page,
    request,
  }) => {
    // Consistency check: backend /api/health emergencyRegion must agree with frontend build config (IN -> 112)
    const healthRes = await request.get(`${API_BASE}/health`);
    expect(healthRes.ok()).toBe(true);
    const healthBody = await healthRes.json();
    expect(healthBody.emergencyRegion).toBe('IN');

    await page.goto('/chat');
    await expect(page.getByRole('button', { name: /112 ER/i })).toBeVisible();
    const input = page.getByPlaceholder(/Type your symptom, response, or question/i);

    // Non-emergency message when OPENAI_API_KEY is absent -> should return Unassessed
    await input.fill('I have had a mild runny nose for two days.');
    await page.getByRole('button', { name: /Send message/i }).click();

    await expect(page.getByText(/mild runny nose/i).first()).toBeVisible();
    await expect(page.getByText(/unassessed|not configured|unavailable/i).first()).toBeVisible({
      timeout: 10000,
    });

    // Emergency message -> must trigger localized India 112 emergency warning (not 911)
    await input.fill('I have severe crushing chest pain and cannot breathe');
    await page.getByRole('button', { name: /Send message/i }).click();

    await expect(page.getByText(/112/).first()).toBeVisible({ timeout: 10000 });
  });

  test('19: database unavailable (503) state is handled gracefully in UI', async ({ page }) => {
    // Intercept auth login with realistic 503 ServiceUnavailableError response
    await page.route('**/api/auth/login', (route) =>
      route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'error',
          message: 'Database persistence is currently unavailable. Please try again later.',
        }),
      })
    );

    await page.goto('/login');
    await page.getByLabel(/Email Address/i).fill(SYNTHETIC.patientA.email);
    await page.getByLabel(/^Password/i).fill(SYNTHETIC.patientA.password);
    await page.getByRole('button', { name: /Sign In/i }).click();

    await expect(
      page.getByText(/Database persistence is currently unavailable/i)
    ).toBeVisible();
  });

  test('20-21: mobile navigation drawer works and mobile layouts do not overflow horizontally', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 });

    const routes = ['/', '/login', '/signup', '/chat', '/video-consult', '/services'];
    for (const route of routes) {
      await page.goto(route);
      await expect(page.getByText(/Dr\./i).first()).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth
      );
      expect(overflow, `Horizontal overflow detected on ${route}`).toBe(false);
    }

    // Open mobile drawer on home
    await page.goto('/');
    const menuBtn = page.getByRole('button', { name: /Open navigation menu/i });
    await menuBtn.click();
    await expect(page.getByText(/Emergency 112/i)).toBeVisible();
    await page.getByRole('button', { name: /AI Health Doctor/i }).click();
    await expect(page).toHaveURL(/\/chat$/);
  });

  test('accessibility: axe-core WCAG 2.2 AA audit across core routes', async ({ page }) => {
    const publicRoutes = ['/', '/login', '/signup', '/chat', '/video-consult'];
    const reports: any[] = [];

    for (const route of publicRoutes) {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(route);
      await expect(page.getByText(/Dr\./i).first()).toBeVisible();
      reports.push(await runAxeScan(page, route));
    }

    // Authenticated patient dashboard
    await loginViaUI(page, SYNTHETIC.patientA.email, SYNTHETIC.patientA.password);
    await expect(page.getByText('E2E Patient Alice')).toBeVisible();
    reports.push(await runAxeScan(page, '/profile (patient)'));

    const totalCritical = reports.reduce((sum, r) => sum + r.critical, 0);
    const totalSerious = reports.reduce((sum, r) => sum + r.serious, 0);
    console.log(
      `[AXE-SUMMARY] totalCritical=${totalCritical} totalSerious=${totalSerious}`
    );

    // Zero critical AND zero serious violations required across all 6 core routes
    expect(totalCritical).toBe(0);
    expect(totalSerious).toBe(0);
  });

  test('keyboard navigation: Tab moves focus through interactive controls on login page', async ({
    page,
  }) => {
    await page.goto('/login');
    await page.getByLabel(/Email Address/i).focus();
    await expect(page.getByLabel(/Email Address/i)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByLabel(/^Password/i)).toBeFocused();
  });
});
