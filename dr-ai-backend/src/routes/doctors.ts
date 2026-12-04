import express, { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import Doctor from '../models/Doctor';
import { NotFoundError, ServiceUnavailableError } from '../errors/AppError';
import { SEED_DOCTORS } from '../seed/seed';
import { config } from '../config/env';

const router = express.Router();

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Get all doctors with filtering by specialty and availability.
 * Reads from MongoDB; falls back to static seed records only in non-production demo mode.
 */
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { specialty, availability, demoOnly } = req.query;

    if (mongoose.connection.readyState !== 1) {
      if (config.NODE_ENV === 'production' || !config.DEMO_MODE) {
        throw new ServiceUnavailableError('Doctor directory database is unavailable.');
      }
      let filtered = [...SEED_DOCTORS];
      if (specialty && specialty !== 'All') {
        filtered = filtered.filter((d) =>
          d.specialty.toLowerCase().includes(String(specialty).toLowerCase())
        );
      }
      if (availability && availability !== 'All') {
        filtered = filtered.filter((d) =>
          d.availability.toLowerCase().includes(String(availability).toLowerCase())
        );
      }
      return res.json({ total: filtered.length, doctors: filtered });
    }

    const query: any = {};
    if (specialty && specialty !== 'All') {
      query.specialty = { $regex: escapeRegex(String(specialty)), $options: 'i' };
    }
    if (availability && availability !== 'All') {
      query.availability = String(availability);
    }
    if (demoOnly === 'true') {
      query.isDemo = true;
    }

    const doctors = await Doctor.find(query).sort({ rating: -1 }).lean();

    if (doctors.length === 0 && config.DEMO_MODE) {
      let filtered = [...SEED_DOCTORS];
      if (specialty && specialty !== 'All') {
        filtered = filtered.filter((d) =>
          d.specialty.toLowerCase().includes(String(specialty).toLowerCase())
        );
      }
      if (availability && availability !== 'All') {
        filtered = filtered.filter((d) =>
          d.availability.toLowerCase().includes(String(availability).toLowerCase())
        );
      }
      return res.json({
        total: filtered.length,
        doctors: filtered,
      });
    }

    res.json({
      total: doctors.length,
      doctors,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * Get specific doctor by ID.
 */
router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    let doctor: any = null;
    if (mongoose.connection.readyState === 1) {
      doctor = await Doctor.findOne({ id: req.params.id }).lean();
    }
    if (!doctor && config.DEMO_MODE) {
      doctor = SEED_DOCTORS.find((d) => d.id === req.params.id) || null;
    }

    if (!doctor) {
      throw new NotFoundError(`Doctor with ID '${req.params.id}' not found.`);
    }

    res.json(doctor);
  } catch (error) {
    next(error);
  }
});

export default router;
