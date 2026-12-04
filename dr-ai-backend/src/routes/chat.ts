import express, { Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { clinicalService } from '../services/ClinicalConversationService';
import { optionalAuth, AuthRequest } from '../middleware/auth';
import { chatLimiter } from '../middleware/rateLimiter';
import { ValidationError } from '../errors/AppError';
import Chat from '../models/Chat';

const router = express.Router();

const ALLOWED_PERSONAS = ['general', 'pediatric', 'derma', 'cardio', 'mental'] as const;
const MAX_IMAGE_BYTES = 3.75 * 1024 * 1024; // 3.75 MB decoded binary

function verifyImageMagicBytes(buffer: Buffer, mimeType: string): boolean {
  if (mimeType === 'image/jpeg') {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return (
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    );
  }
  if (mimeType === 'image/webp') {
    return (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

/**
 * AI Clinical Triage endpoint.
 * Validates request, runs safety rule evaluation, enforces structured output schema,
 * and records session provenance.
 */
router.post('/message', chatLimiter, optionalAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { message, persona = 'general', history = [] } = req.body;

    if (!message || typeof message !== 'string') {
      throw new ValidationError('A non-empty text message is required.');
    }

    const safePersona =
      typeof persona === 'string' && (ALLOWED_PERSONAS as readonly string[]).includes(persona)
        ? persona
        : 'general';

    if (history !== undefined && !Array.isArray(history)) {
      throw new ValidationError('Conversation history must be an array.');
    }

    const assessment = await clinicalService.processMessage({
      message,
      persona: safePersona,
      history,
      userId: req.user?.userId,
    });

    // If authenticated and DB is connected, persist conversation turn in user's chat history
    if (req.user?.userId && mongoose.connection.readyState === 1) {
      try {
        let chat = await Chat.findOne({ userId: req.user.userId, persona: safePersona }).sort({
          updatedAt: -1,
        });
        if (!chat) {
          chat = new Chat({
            userId: req.user.userId,
            title: `${safePersona.toUpperCase()} Clinical Triage`,
            persona: safePersona,
            messages: [],
          });
        }
        chat.messages.push({
          content: message.trim().slice(0, 2500),
          sender: 'user',
          timestamp: new Date(),
        });
        chat.messages.push({
          content: assessment.summary,
          sender: 'ai',
          timestamp: new Date(),
          metadata: assessment,
        });
        await chat.save();
      } catch (err) {
        console.warn('Failed to persist chat session:', err);
      }
    }

    res.json(assessment);
  } catch (error) {
    next(error);
  }
});

/**
 * Clinical Image Intake Validation (Demo Prototype).
 * Decodes Base64, enforces size bounds, and verifies binary file signatures matching MIME type.
 * Does NOT persist images to disk or cloud storage and does NOT fabricate automated vision diagnosis.
 */
router.post('/upload-image', optionalAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { imageBase64, mimeType } = req.body;

    if (!imageBase64 || typeof imageBase64 !== 'string') {
      throw new ValidationError('Base64 image payload is required.');
    }

    const allowedMimeTypes = ['image/jpeg', 'image/png', 'image/webp'];
    if (!mimeType || typeof mimeType !== 'string' || !allowedMimeTypes.includes(mimeType)) {
      throw new ValidationError(
        `Unsupported MIME type: '${mimeType}'. Allowed formats: JPEG, PNG, WEBP.`
      );
    }

    // Strip optional data URI prefix and validate Base64 encoding
    const rawBase64 = imageBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '').trim();
    if (!rawBase64 || !/^[A-Za-z0-9+/=]+$/.test(rawBase64)) {
      throw new ValidationError('Invalid Base64 image encoding.');
    }

    const decoded = Buffer.from(rawBase64, 'base64');
    if (decoded.length === 0) {
      throw new ValidationError('Decoded image payload is empty.');
    }

    if (decoded.length > MAX_IMAGE_BYTES) {
      throw new ValidationError('Image file size exceeds maximum allowable threshold (3.75 MB).');
    }

    if (!verifyImageMagicBytes(decoded, mimeType)) {
      throw new ValidationError(
        `Image binary signature does not match declared MIME type '${mimeType}'.`
      );
    }

    res.json({
      status: 'received_for_review',
      reviewMode: 'demo_clinician_intake',
      persisted: false,
      label: 'Image intake validated in-memory for demo clinician review (not persisted)',
      message:
        'Image binary signature and size validated. In this prototype, images are not stored on disk or cloud storage and no automated vision diagnosis is performed.',
      verifiedFormat: mimeType,
      byteSize: decoded.length,
      uploadedAt: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
});

/**
 * Get authenticated user's consultation chat sessions.
 */
router.get('/history', optionalAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (!req.user?.userId || mongoose.connection.readyState !== 1) {
      return res.json([
        {
          id: 'demo-session-101',
          title: 'Cephalalgia & Tension Symptom Triage (Demo)',
          date: 'May 18, 2024',
          messagesCount: 4,
          urgency: 'Moderate',
          isDemo: true,
        },
      ]);
    }

    const chats = await Chat.find({ userId: req.user.userId })
      .sort({ updatedAt: -1 })
      .lean();

    const formatted = chats.map((c) => ({
      id: c._id,
      title: c.title,
      persona: c.persona,
      date: new Date(c.createdAt).toLocaleDateString(),
      messagesCount: c.messages.length,
      lastMessage: c.messages[c.messages.length - 1]?.content,
      isDemo: false,
    }));

    res.json(formatted);
  } catch (error) {
    next(error);
  }
});

export default router;
