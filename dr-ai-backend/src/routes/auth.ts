import express, { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import User, { IUser, UserRole } from '../models/User';
import { authenticate, authorize, AuthRequest } from '../middleware/auth';
import { authLimiter, passwordResetLimiter } from '../middleware/rateLimiter';
import { ValidationError, AuthenticationError, NotFoundError, ServiceUnavailableError } from '../errors/AppError';
import { config } from '../config/env';
import { emailService } from '../services/EmailService';

const router = express.Router();

const PASSWORD_POLICY_REGEX = /^(?=.*[A-Za-z])(?=.*\d).{8,128}$/;

function validatePasswordComplexity(password: unknown): string {
  if (!password || typeof password !== 'string' || !PASSWORD_POLICY_REGEX.test(password)) {
    throw new ValidationError(
      'Password must be at least 8 characters long (max 128) and include at least one letter and one number.'
    );
  }
  return password;
}

/**
 * Register new patient or provider.
 * Role defaults strictly to 'patient' to prevent privilege escalation via mass assignment.
 */
router.post('/register', authLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { name, email, password } = req.body;

    if (!name || typeof name !== 'string' || !name.trim()) {
      throw new ValidationError('Valid name is required.');
    }
    if (!email || typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new ValidationError('A valid email address is required.');
    }
    const validPassword = validatePasswordComplexity(password);

    const normalizedEmail = email.trim().toLowerCase();

    // Check if user already exists
    const existingUser = await User.findOne({ email: normalizedEmail });
    if (existingUser) {
      throw new ValidationError('An account with this email address already exists.');
    }

    // Role cannot be escalated from the client
    const user: IUser = new User({
      name: name.trim(),
      email: normalizedEmail,
      password: validPassword,
      role: 'patient' as UserRole, // Strictly derived server-side
    });

    await user.save();

    // Sign JWT with strict claims
    const token = jwt.sign(
      {
        userId: String(user._id),
        email: user.email,
        role: user.role,
        name: user.name,
        tokenVersion: user.tokenVersion,
      },
      config.JWT_SECRET,
      { expiresIn: '24h', algorithm: 'HS256' }
    );

    res.status(201).json({
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
      },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * Login existing user.
 */
router.post('/login', authLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      throw new ValidationError('Email and password are required.');
    }

    const normalizedEmail = String(email).trim().toLowerCase();

    // Explicitly select password field
    const user = await User.findOne({ email: normalizedEmail }).select('+password');
    if (!user) {
      throw new AuthenticationError('Invalid email or password.');
    }

    if (user.isActive === false) {
      throw new AuthenticationError('Account is disabled.');
    }

    if (config.NODE_ENV === 'production' && user.isDemo) {
      throw new AuthenticationError('Demo accounts are disabled in production.');
    }

    const isMatch = await user.comparePassword(String(password));
    if (!isMatch) {
      throw new AuthenticationError('Invalid email or password.');
    }

    const token = jwt.sign(
      {
        userId: String(user._id),
        email: user.email,
        role: user.role,
        name: user.name,
        tokenVersion: user.tokenVersion,
      },
      config.JWT_SECRET,
      { expiresIn: '24h', algorithm: 'HS256' }
    );

    res.json({
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        avatar: user.avatar,
        phone: user.phone,
        dateOfBirth: user.dateOfBirth,
        bloodGroup: user.bloodGroup,
        height: user.height,
        weight: user.weight,
        location: user.location,
        allergies: user.allergies,
        chronicConditions: user.chronicConditions,
        medications: user.medications,
        specialty: user.specialty,
        licenseNumber: user.licenseNumber,
        isDemo: user.isDemo,
      },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * Get current authenticated user profile.
 */
router.get('/me', authenticate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const user = await User.findById(req.user!.userId);
    if (!user) {
      throw new NotFoundError('User profile not found.');
    }

    res.json({
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        avatar: user.avatar,
        phone: user.phone,
        dateOfBirth: user.dateOfBirth,
        bloodGroup: user.bloodGroup,
        height: user.height,
        weight: user.weight,
        location: user.location,
        emergencyContact: user.emergencyContact,
        allergies: user.allergies,
        chronicConditions: user.chronicConditions,
        medications: user.medications,
        specialty: user.specialty,
        licenseNumber: user.licenseNumber,
        isDemo: user.isDemo,
      },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * Update authenticated user profile.
 * Rejects mass assignment of role or credentials.
 */
router.put('/profile', authenticate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const updates: Record<string, any> = {};
    const stringFields = ['name', 'avatar', 'phone', 'dateOfBirth', 'bloodGroup', 'height', 'weight', 'location'];
    for (const key of stringFields) {
      if (req.body[key] !== undefined) {
        if (typeof req.body[key] !== 'string') {
          throw new ValidationError(`Field '${key}' must be a string.`);
        }
        const trimmed = req.body[key].trim();
        if (key === 'name' && !trimmed) {
          throw new ValidationError('Name cannot be empty.');
        }
        if (trimmed.length > 500) {
          throw new ValidationError(`Field '${key}' exceeds maximum length.`);
        }
        updates[key] = trimmed;
      }
    }

    if (req.body.emergencyContact !== undefined) {
      const ec = req.body.emergencyContact;
      if (!ec || typeof ec !== 'object' || Array.isArray(ec)) {
        throw new ValidationError('emergencyContact must be an object.');
      }
      updates.emergencyContact = {
        name: typeof ec.name === 'string' ? ec.name.trim().slice(0, 100) : '',
        relation: typeof ec.relation === 'string' ? ec.relation.trim().slice(0, 60) : '',
        phone: typeof ec.phone === 'string' ? ec.phone.trim().slice(0, 40) : '',
      };
    }

    for (const arrField of ['allergies', 'chronicConditions'] as const) {
      if (req.body[arrField] !== undefined) {
        if (!Array.isArray(req.body[arrField]) || !req.body[arrField].every((x: any) => typeof x === 'string')) {
          throw new ValidationError(`Field '${arrField}' must be an array of strings.`);
        }
        updates[arrField] = req.body[arrField].map((x: string) => x.trim().slice(0, 120)).filter(Boolean);
      }
    }

    if (req.body.medications !== undefined) {
      if (!Array.isArray(req.body.medications)) {
        throw new ValidationError('medications must be an array.');
      }
      updates.medications = req.body.medications.map((m: any) => {
        if (!m || typeof m !== 'object' || typeof m.name !== 'string' || !m.name.trim()) {
          throw new ValidationError('Each medication must include a valid name.');
        }
        return {
          id: typeof m.id === 'string' && m.id.trim() ? m.id.trim() : crypto.randomUUID(),
          name: m.name.trim().slice(0, 120),
          dosage: typeof m.dosage === 'string' ? m.dosage.trim().slice(0, 80) : '',
          frequency: typeof m.frequency === 'string' ? m.frequency.trim().slice(0, 80) : '',
          startDate: typeof m.startDate === 'string' ? m.startDate.trim().slice(0, 40) : '',
          prescribedBy: typeof m.prescribedBy === 'string' ? m.prescribedBy.trim().slice(0, 120) : '',
        };
      });
    }

    const updatedUser = await User.findByIdAndUpdate(req.user!.userId, updates, {
      returnDocument: 'after',
      runValidators: true,
    });

    if (!updatedUser) {
      throw new NotFoundError('User profile not found.');
    }

    res.json({
      user: {
        id: updatedUser._id,
        name: updatedUser.name,
        email: updatedUser.email,
        role: updatedUser.role,
        avatar: updatedUser.avatar,
        phone: updatedUser.phone,
        dateOfBirth: updatedUser.dateOfBirth,
        bloodGroup: updatedUser.bloodGroup,
        height: updatedUser.height,
        weight: updatedUser.weight,
        location: updatedUser.location,
        emergencyContact: updatedUser.emergencyContact,
        allergies: updatedUser.allergies,
        chronicConditions: updatedUser.chronicConditions,
        medications: updatedUser.medications,
        isDemo: updatedUser.isDemo,
      },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * Request password recovery.
 * Generates cryptographic reset token, stores hash + expiration.
 * Does not reveal whether the account exists.
 */
router.post('/forgot-password', passwordResetLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (config.NODE_ENV === 'production' && !emailService.isConfigured()) {
      throw new ServiceUnavailableError(
        'Password recovery email delivery is not configured in this environment.'
      );
    }

    const { email } = req.body;
    if (!email || typeof email !== 'string') {
      throw new ValidationError('Email address is required.');
    }

    const normalizedEmail = email.trim().toLowerCase();
    const user = await User.findOne({ email: normalizedEmail });

    if (user && !(config.NODE_ENV === 'production' && user.isDemo) && user.isActive !== false) {
      // Generate unguessable reset token (32 random bytes)
      const resetToken = crypto.randomBytes(32).toString('hex');

      // Hash token before storing in database
      user.resetPasswordToken = crypto.createHash('sha256').update(resetToken).digest('hex');
      user.resetPasswordExpires = new Date(Date.now() + 60 * 60 * 1000); // 1 hour validity
      await user.save();

      // Dispatch via email service abstraction
      const sendResult = await emailService.sendEmail({
        to: user.email,
        subject: 'Dr.AI - Password Reset Request',
        text: `You requested a password reset for your Dr.AI account.\n\nYour reset token is: ${resetToken}\n\nThis token will expire in 60 minutes.\nIf you did not request this, please ignore this message.`,
      });

      if (config.NODE_ENV === 'production' && !sendResult.delivered) {
        throw new ServiceUnavailableError('Failed to dispatch password reset email.');
      }
    }

    // Always respond with identical message to prevent user enumeration
    res.json({
      message: 'If an account exists with that email address, password reset instructions have been sent.',
    });
  } catch (error) {
    next(error);
  }
});

/**
 * Complete password reset using verified token.
 */
router.post('/reset-password', passwordResetLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { token, newPassword } = req.body;

    if (!token || typeof token !== 'string') {
      throw new ValidationError('Reset token is required.');
    }
    const validNewPassword = validatePasswordComplexity(newPassword);

    // Hash incoming token to compare with stored hash
    const hashedToken = crypto.createHash('sha256').update(token.trim()).digest('hex');

    const user = await User.findOne({
      resetPasswordToken: hashedToken,
      resetPasswordExpires: { $gt: new Date() },
    }).select('+resetPasswordToken +resetPasswordExpires');

    if (!user) {
      throw new ValidationError('Password reset token is invalid or has expired.');
    }

    // Set new password (will be re-hashed by pre-save hook)
    user.password = validNewPassword;
    // Invalidate reset token to prevent replay attacks
    user.resetPasswordToken = undefined;
    user.resetPasswordExpires = undefined;
    // Revoke all previously issued JWTs by incrementing tokenVersion
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    await user.save();

    res.json({
      message: 'Password successfully updated. You may now log in with your new credentials.',
    });
  } catch (error) {
    next(error);
  }
});

/**
 * Logout current user and revoke all previously issued JWTs server-side
 * by atomically incrementing user.tokenVersion.
 * NOTE: Because revocation uses tokenVersion (bounded per-user integer),
 * logging out invalidates ALL active sessions for this user account.
 */
router.post('/logout', authenticate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const updated = await User.findByIdAndUpdate(
      req.user!.userId,
      { $inc: { tokenVersion: 1 } },
      { returnDocument: 'after' }
    ).select('_id tokenVersion');

    if (!updated) {
      throw new NotFoundError('User account not found.');
    }

    res.json({
      message: 'Logged out successfully. All active sessions for this account have been revoked.',
      sessionsRevoked: true,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * Admin: List all users.
 * Strictly restricted to authenticated users with 'admin' role.
 */
router.get('/users', authenticate, authorize('admin'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const users = await User.find({}, '-password -resetPasswordToken -resetPasswordExpires').lean();
    res.json(users);
  } catch (error) {
    next(error);
  }
});

export default router;