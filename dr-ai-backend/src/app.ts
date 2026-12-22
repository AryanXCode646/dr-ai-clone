// Node 26+ compatibility polyfill for legacy dependencies
import buffer from 'buffer';
if (!(buffer as any).SlowBuffer) {
  (buffer as any).SlowBuffer = buffer.Buffer;
}

import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import mongoose from 'mongoose';
import authRoutes from './routes/auth';
import chatRoutes from './routes/chat';
import doctorRoutes from './routes/doctors';
import appointmentRoutes from './routes/appointments';
import prescriptionRoutes from './routes/prescriptions';
import { errorHandler } from './middleware/errorHandler';
import { requestLogger } from './middleware/observability';
import { noSqlInjectionSanitizer } from './middleware/sanitize';
import { NotFoundError, ServiceUnavailableError } from './errors/AppError';
import { config } from './config/env';
import { getEmergencyConfig } from './config/emergency';

export const app = express();

// Security HTTP headers
app.use(
  helmet({
    contentSecurityPolicy: false, // Disabled for API prototype compatibility with frontend
    crossOriginEmbedderPolicy: false,
  })
);

// CORS configuration: strict explicit allowlist in production
const allowedOrigins = config.CORS_ORIGIN.split(',')
  .map((o) => o.trim())
  .filter(Boolean);

const corsOriginOption: boolean | string[] =
  config.NODE_ENV === 'production'
    ? allowedOrigins.length > 0 && !allowedOrigins.includes('*')
      ? allowedOrigins
      : false
    : config.CORS_ORIGIN === '*'
    ? true
    : Array.from(new Set([...allowedOrigins, 'http://localhost:3000']));

app.use(
  cors({
    origin: corsOriginOption,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-ID'],
    credentials: true,
  })
);

// Body parsing with safe size boundary
app.use(express.json({ limit: '5mb' }));

// Observability and Structured Request Logging
app.use(requestLogger);

// Global NoSQL Query Injection Neutralizer
app.use(noSqlInjectionSanitizer);

const MONGO_STATE_MAP: Record<number, string> = {
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting',
};

/**
 * Ensures MongoDB persistence is connected before handling DB-backed routes.
 */
export const requireDatabase = (req: Request, res: Response, next: NextFunction) => {
  if (mongoose.connection.readyState !== 1) {
    return next(
      new ServiceUnavailableError(
        'Database persistence is currently unavailable. Please try again later.'
      )
    );
  }
  next();
};

// Liveness Endpoint
app.get('/api/health', (req: Request, res: Response) => {
  const dbState = MONGO_STATE_MAP[mongoose.connection.readyState] || 'unknown';
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    service: 'Dr.AI Telehealth & Clinical Intelligence API',
    version: '2.0.0',
    environment: config.NODE_ENV,
    demoMode: config.DEMO_MODE,
    emergencyRegion: getEmergencyConfig().regionCode,
    database: dbState,
  });
});

// Readiness Endpoint (reflects actual MongoDB availability)
app.get('/api/health/ready', (req: Request, res: Response) => {
  const isConnected = mongoose.connection.readyState === 1;
  const dbState = MONGO_STATE_MAP[mongoose.connection.readyState] || 'unknown';
  res.status(isConnected ? 200 : 503).json({
    status: isConnected ? 'ready' : 'not_ready',
    database: dbState,
    timestamp: new Date().toISOString(),
  });
});

// Primary API Namespaces
app.use('/api/auth', requireDatabase, authRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/doctors', doctorRoutes);
app.use('/api/appointments', requireDatabase, appointmentRoutes);
app.use('/api/prescriptions', requireDatabase, prescriptionRoutes);

// Catch-all 404 for undefined routes
app.use((req: Request, res: Response, next: NextFunction) => {
  next(new NotFoundError(`Cannot ${req.method} ${req.originalUrl}`));
});

// Centralized Safe Error Handler
app.use(errorHandler);

export default app;
