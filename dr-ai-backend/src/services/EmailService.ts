import { config } from '../config/env';

export interface SendEmailOptions {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface EmailSendResult {
  delivered: boolean;
  mode: 'webhook' | 'test' | 'unconfigured';
}

export interface EmailService {
  isConfigured(): boolean;
  sendEmail(options: SendEmailOptions): Promise<EmailSendResult>;
}

/**
 * Webhook/HTTP email transport for production/staging deployments.
 * Requires EMAIL_WEBHOOK_URL to be configured.
 */
class WebhookEmailService implements EmailService {
  constructor(
    private readonly webhookUrl: string,
    private readonly apiKey?: string,
    private readonly fromAddress: string = 'no-reply@dr-ai.local'
  ) {}

  isConfigured(): boolean {
    return Boolean(this.webhookUrl);
  }

  async sendEmail(options: SendEmailOptions): Promise<EmailSendResult> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.apiKey) {
      headers['Authorization'] = `Bearer ${this.apiKey}`;
    }

    const response = await fetch(this.webhookUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        from: this.fromAddress,
        to: options.to,
        subject: options.subject,
        text: options.text,
        html: options.html,
      }),
    });

    if (!response.ok) {
      throw new Error(`Email transport failed with status ${response.status}`);
    }

    return { delivered: true, mode: 'webhook' };
  }
}

/**
 * Safe unconfigured transport: never logs raw reset tokens or secrets,
 * and truthfully reports that external email delivery is not configured.
 */
class UnconfiguredEmailService implements EmailService {
  isConfigured(): boolean {
    return false;
  }

  async sendEmail(options: SendEmailOptions): Promise<EmailSendResult> {
    if (config.NODE_ENV !== 'test') {
      console.warn(
        `[EMAIL SERVICE] External email transport is not configured. Delivery skipped for recipient=${options.to} subject="${options.subject}" [CONTENT REDACTED].`
      );
    }
    return { delivered: false, mode: 'unconfigured' };
  }
}

/**
 * In-memory test store for assertions in test suites.
 */
export class TestEmailService implements EmailService {
  public sentEmails: SendEmailOptions[] = [];

  isConfigured(): boolean {
    return true;
  }

  async sendEmail(options: SendEmailOptions): Promise<EmailSendResult> {
    this.sentEmails.push(options);
    return { delivered: true, mode: 'test' };
  }

  clear(): void {
    this.sentEmails = [];
  }
}

export function createEmailService(): EmailService {
  if (config.NODE_ENV === 'test') {
    return new TestEmailService();
  }
  if (config.EMAIL_WEBHOOK_URL) {
    return new WebhookEmailService(config.EMAIL_WEBHOOK_URL, config.EMAIL_API_KEY, config.EMAIL_FROM);
  }
  return new UnconfiguredEmailService();
}

export const emailService: EmailService = createEmailService();
