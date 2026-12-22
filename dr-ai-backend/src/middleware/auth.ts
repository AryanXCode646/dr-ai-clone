import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { AuthenticationError, AuthorizationError } from '../errors/AppError';
import { config } from '../config/env';
import User, { UserRole } from '../models/User';

export interface AuthPayload {
  userId: string;
  email: string;
  role: UserRole;
  name?: string;
  tokenVersion?: number;
  iat?: number;
  exp?: number;
}

export interface AuthRequest extends Request {
  user?: AuthPayload;
}

/**
 * Verifies JWT token, validates active user record + tokenVersion in DB,
 * and binds verified user identity to the request.
 * Strictly enforces HS256 to defeat alg:none and algorithm confusion attacks.
 */
export const authenticate = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const authHeader = req.header('Authorization');
    if (!authHeader) {
      throw new AuthenticationError('No authorization header provided');
    }

    if (!authHeader.startsWith('Bearer ')) {
      throw new AuthenticationError('Authorization header must use Bearer scheme');
    }

    const token = authHeader.substring(7).trim();
    if (!token) {
      throw new AuthenticationError('Authentication token is missing');
    }

    const decoded = jwt.verify(token, config.JWT_SECRET, {
      algorithms: ['HS256'],
    }) as AuthPayload;

    if (!decoded.userId || !decoded.role) {
      throw new AuthenticationError('Malformed token payload');
    }

    // Verify user status, demo-account policy, and tokenVersion against database when connected
    if (mongoose.connection.readyState === 1) {
      const user = await User.findById(decoded.userId)
        .select('role isActive isDemo tokenVersion name email')
        .lean();

      if (!user) {
        throw new AuthenticationError('Account no longer exists.');
      }
      if (user.isActive === false) {
        throw new AuthenticationError('Account is disabled.');
      }
      if (config.NODE_ENV === 'production' && user.isDemo) {
        throw new AuthenticationError('Demo accounts are disabled in production.');
      }

      const tokenVer = typeof decoded.tokenVersion === 'number' ? decoded.tokenVersion : 0;
      const userVer = typeof user.tokenVersion === 'number' ? user.tokenVersion : 0;
      if (tokenVer !== userVer) {
        throw new AuthenticationError('Session has been invalidated. Please log in again.');
      }

      req.user = {
        ...decoded,
        role: user.role,
        name: user.name,
        email: user.email,
      };
    } else {
      req.user = decoded;
    }

    next();
  } catch (err: any) {
    if (err instanceof AuthenticationError) {
      return next(err);
    }
    if (err.name === 'TokenExpiredError') {
      return next(new AuthenticationError('Authentication token has expired. Please log in again.'));
    }
    if (err.name === 'JsonWebTokenError') {
      return next(new AuthenticationError('Invalid authentication token'));
    }
    next(new AuthenticationError('Authentication failed'));
  }
};

/**
 * Role-Based Access Control (RBAC) middleware.
 * Verifies that the authenticated user possesses one of the required roles.
 */
export const authorize = (...allowedRoles: UserRole[]) => {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return next(new AuthenticationError('Authentication required before authorization'));
    }

    if (!allowedRoles.includes(req.user.role)) {
      return next(
        new AuthorizationError(
          `Forbidden: Required role [${allowedRoles.join(', ')}], but your role is '${req.user.role}'`
        )
      );
    }

    next();
  };
};

/**
 * Optional authentication: attaches user if valid token present, does not reject if missing.
 */
export const optionalAuth = async (req: AuthRequest, res: Response, next: NextFunction) => {
  const authHeader = req.header('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return next();
  }

  const token = authHeader.substring(7).trim();
  if (!token) {
    return next();
  }

  try {
    const decoded = jwt.verify(token, config.JWT_SECRET, {
      algorithms: ['HS256'],
    }) as AuthPayload;

    if (mongoose.connection.readyState === 1 && decoded.userId) {
      const user = await User.findById(decoded.userId)
        .select('role isActive isDemo tokenVersion name email')
        .lean();
      if (
        user &&
        user.isActive !== false &&
        !(config.NODE_ENV === 'production' && user.isDemo) &&
        (typeof decoded.tokenVersion === 'number' ? decoded.tokenVersion : 0) ===
          (typeof user.tokenVersion === 'number' ? user.tokenVersion : 0)
      ) {
        req.user = {
          ...decoded,
          role: user.role,
          name: user.name,
          email: user.email,
        };
      }
    } else {
      req.user = decoded;
    }
  } catch {
    // Ignore invalid tokens in optional auth
  }

  next();
};
