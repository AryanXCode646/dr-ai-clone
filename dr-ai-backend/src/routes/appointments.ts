import express, { Response, NextFunction } from 'express';
import crypto from 'crypto';
import mongoose from 'mongoose';
import Appointment, { AppointmentStatus, AppointmentType } from '../models/Appointment';
import User from '../models/User';
import Doctor from '../models/Doctor';
import { authenticate, AuthRequest } from '../middleware/auth';
import { appointmentBookingLimiter } from '../middleware/rateLimiter';
import {
  ValidationError,
  NotFoundError,
  AuthorizationError,
  ConflictError,
} from '../errors/AppError';
import { SEED_DOCTORS } from '../seed/seed';
import { config } from '../config/env';

const router = express.Router();

const ALLOWED_TYPES: AppointmentType[] = ['video', 'audio', 'in-person'];
const ALLOWED_STATUSES: AppointmentStatus[] = [
  'scheduled',
  'confirmed',
  'in_progress',
  'completed',
  'cancelled',
];

function parseScheduledDateTime(
  dateInput: unknown,
  timeInput: unknown
): { scheduledStart: Date; scheduledEnd: Date; normalizedDate: string; normalizedTime: string } {
  if (typeof dateInput !== 'string' || !dateInput.trim()) {
    throw new ValidationError('Appointment date is required.');
  }
  if (typeof timeInput !== 'string' || !timeInput.trim()) {
    throw new ValidationError('Appointment time slot is required.');
  }

  const dateStr = dateInput.trim();
  const timeStr = timeInput.trim();

  let year: number;
  let month: number; // 1-12
  let day: number;

  const lowerDate = dateStr.toLowerCase();
  if (lowerDate === 'today') {
    const now = new Date();
    year = now.getUTCFullYear();
    month = now.getUTCMonth() + 1;
    day = now.getUTCDate();
  } else if (lowerDate === 'tomorrow') {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    year = tomorrow.getUTCFullYear();
    month = tomorrow.getUTCMonth() + 1;
    day = tomorrow.getUTCDate();
  } else {
    const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
    if (!dateMatch) {
      throw new ValidationError("Invalid date format. Expected 'YYYY-MM-DD', 'Today', or 'Tomorrow'.");
    }
    year = parseInt(dateMatch[1], 10);
    month = parseInt(dateMatch[2], 10);
    day = parseInt(dateMatch[3], 10);

    const check = new Date(Date.UTC(year, month - 1, day));
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() + 1 !== month ||
      check.getUTCDate() !== day
    ) {
      throw new ValidationError(`Invalid calendar date '${dateStr}'.`);
    }
  }

  const timeMatch = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(timeStr);
  if (!timeMatch) {
    throw new ValidationError("Invalid time format. Expected 'H:MM AM/PM' (e.g. '2:30 PM').");
  }

  const rawHours = parseInt(timeMatch[1], 10);
  const minutes = parseInt(timeMatch[2], 10);
  const meridiem = timeMatch[3].toUpperCase();

  if (rawHours < 1 || rawHours > 12 || minutes < 0 || minutes > 59) {
    throw new ValidationError(`Invalid time value '${timeStr}'.`);
  }

  let hours24 = rawHours;
  if (meridiem === 'PM' && hours24 < 12) hours24 += 12;
  if (meridiem === 'AM' && hours24 === 12) hours24 = 0;

  const scheduledStart = new Date(Date.UTC(year, month - 1, day, hours24, minutes, 0, 0));
  if (isNaN(scheduledStart.getTime())) {
    throw new ValidationError('Unable to parse scheduled appointment date and time.');
  }

  if (scheduledStart.getTime() < Date.now() - 60_000) {
    throw new ValidationError('Appointments cannot be scheduled in the past.');
  }

  const scheduledEnd = new Date(scheduledStart.getTime() + 30 * 60 * 1000);
  const normalizedDate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const normalizedTime = `${rawHours}:${String(minutes).padStart(2, '0')} ${meridiem}`;

  return { scheduledStart, scheduledEnd, normalizedDate, normalizedTime };
}

function assertValidObjectId(id: string, label: string = 'Appointment ID') {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new ValidationError(`Invalid ${label}.`);
  }
}

/**
 * List appointments with server-side authorization and tenant isolation.
 * Patients see only their appointments; doctors see their consults; admins see all.
 */
router.get('/', authenticate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userRole = req.user!.role;
    const userId = req.user!.userId;

    const filter: any = {};
    if (userRole === 'patient') {
      filter.patient = userId;
    } else if (userRole === 'doctor') {
      filter.$or = [{ doctorId: userId }, { doctorName: req.user!.name }];
    }

    const appointments = await Appointment.find(filter)
      .sort({ scheduledStart: -1 })
      .lean();

    res.json(appointments);
  } catch (error) {
    next(error);
  }
});

/**
 * Book a new appointment with verified server-side identity, strict date/time validation,
 * and atomic overlap/concurrency protection.
 */
router.post(
  '/',
  authenticate,
  appointmentBookingLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { doctorId, date, time, type = 'video', reason } = req.body;

      if (!doctorId || typeof doctorId !== 'string') {
        throw new ValidationError('Doctor ID is required.');
      }
      if (!ALLOWED_TYPES.includes(type)) {
        throw new ValidationError(`Invalid appointment type '${type}'. Allowed: video, audio, in-person.`);
      }
      if (!reason || typeof reason !== 'string' || !reason.trim()) {
        throw new ValidationError('Reason for consultation is required.');
      }

      // 1. Authoritative patient identity derived exclusively from authenticated server session
      const patient = await User.findById(req.user!.userId);
      if (!patient) {
        throw new NotFoundError('Authenticated patient record could not be resolved.');
      }

      // 2. Validate Doctor identity
      let doctor: any = await Doctor.findOne({ id: doctorId.trim() }).lean();
      if (!doctor && config.DEMO_MODE) {
        doctor = SEED_DOCTORS.find((d) => d.id === doctorId.trim()) || null;
      }

      if (!doctor) {
        throw new NotFoundError(`Doctor with ID '${doctorId}' does not exist.`);
      }

      // 3. Parse & validate scheduling timestamps (rejects invalid/past dates)
      const { scheduledStart, scheduledEnd } = parseScheduledDateTime(date, time);

      // 4. Overlap check for doctor and patient
      const activeStatuses = ['scheduled', 'confirmed', 'in_progress'];
      const conflictingDoctorApt = await Appointment.findOne({
        doctorId: doctor.id,
        status: { $in: activeStatuses },
        scheduledStart: { $lt: scheduledEnd },
        scheduledEnd: { $gt: scheduledStart },
      });

      if (conflictingDoctorApt) {
        throw new ConflictError(
          `Doctor ${doctor.name} already has a confirmed booking overlapping ${time} on ${date}. Please select another time slot.`
        );
      }

      const conflictingPatientApt = await Appointment.findOne({
        patient: patient._id,
        status: { $in: activeStatuses },
        scheduledStart: { $lt: scheduledEnd },
        scheduledEnd: { $gt: scheduledStart },
      });

      if (conflictingPatientApt) {
        throw new ConflictError(
          'You already have an active appointment overlapping this time slot.'
        );
      }

      // 5. Generate secure meeting room identifier
      const meetingRoomId = `room-${crypto.randomBytes(8).toString('hex')}`;

      // 6. Create persisted appointment (compound partial unique index guards exact-slot races)
      const appointment = new Appointment({
        patient: patient._id,
        patientName: patient.name,
        patientEmail: patient.email,
        doctorId: doctor.id,
        doctorName: doctor.name,
        doctorSpecialty: doctor.specialty,
        doctorImage: doctor.image,
        doctorFee: doctor.fee,
        scheduledStart,
        scheduledEnd,
        dateStr: String(date).trim(),
        timeStr: String(time).trim(),
        type: type as AppointmentType,
        status: 'scheduled',
        reason: reason.trim().slice(0, 500),
        meetingRoomId,
      });

      await appointment.save();

      // 7. Deterministic post-write overlap verification for non-identical overlapping slots.
      // Tie-breaks by (createdAt, _id) so exactly one concurrent request wins and losers roll back cleanly.
      const isEarlierThanSelf = (other: { createdAt: Date; _id: unknown }): boolean => {
        const otherMs = other.createdAt.getTime();
        const selfMs = appointment.createdAt.getTime();
        if (otherMs !== selfMs) return otherMs < selfMs;
        return String(other._id) < String(appointment._id);
      };

      const doctorRaceOverlap = await Appointment.findOne({
        _id: { $ne: appointment._id },
        doctorId: doctor.id,
        status: { $in: activeStatuses },
        scheduledStart: { $lt: scheduledEnd },
        scheduledEnd: { $gt: scheduledStart },
      })
        .sort({ createdAt: 1, _id: 1 })
        .select('_id createdAt')
        .lean();

      if (doctorRaceOverlap && isEarlierThanSelf(doctorRaceOverlap)) {
        await Appointment.deleteOne({ _id: appointment._id });
        throw new ConflictError(
          `Doctor ${doctor.name} already has a confirmed booking overlapping ${time} on ${date}. Please select another time slot.`
        );
      }

      const patientRaceOverlap = await Appointment.findOne({
        _id: { $ne: appointment._id },
        patient: patient._id,
        status: { $in: activeStatuses },
        scheduledStart: { $lt: scheduledEnd },
        scheduledEnd: { $gt: scheduledStart },
      })
        .sort({ createdAt: 1, _id: 1 })
        .select('_id createdAt')
        .lean();

      if (patientRaceOverlap && isEarlierThanSelf(patientRaceOverlap)) {
        await Appointment.deleteOne({ _id: appointment._id });
        throw new ConflictError(
          'You already have an active appointment overlapping this time slot.'
        );
      }

      res.status(201).json(appointment);
    } catch (error: any) {
      if (error.code === 11000) {
        return next(
          new ConflictError(
            'Doctor already has a confirmed booking at the requested date and time slot. Please select another time slot.'
          )
        );
      }
      next(error);
    }
  }
);

/**
 * Get appointment by ID with strict ownership verification.
 */
router.get('/:id', authenticate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    assertValidObjectId(req.params.id);
    const appointment = await Appointment.findById(req.params.id);
    if (!appointment) {
      throw new NotFoundError('Appointment not found.');
    }

    const isPatient = appointment.patient.toString() === req.user!.userId;
    const isAssignedDoctor =
      req.user!.role === 'doctor' &&
      (appointment.doctorId === req.user!.userId || appointment.doctorName === req.user!.name);
    const isAdmin = req.user!.role === 'admin';

    if (!isPatient && !isAssignedDoctor && !isAdmin) {
      throw new AuthorizationError('You do not have permission to view this appointment.');
    }

    res.json(appointment);
  } catch (error) {
    next(error);
  }
});

/**
 * Cancel appointment with legal state transition check and audit metadata recording.
 */
router.post('/:id/cancel', authenticate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    assertValidObjectId(req.params.id);
    const appointment = await Appointment.findById(req.params.id);
    if (!appointment) {
      throw new NotFoundError('Appointment not found.');
    }

    const isPatient = appointment.patient.toString() === req.user!.userId;
    const isAssignedDoctor =
      req.user!.role === 'doctor' &&
      (appointment.doctorId === req.user!.userId || appointment.doctorName === req.user!.name);
    const isAdmin = req.user!.role === 'admin';

    if (!isPatient && !isAssignedDoctor && !isAdmin) {
      throw new AuthorizationError('You do not have permission to cancel this appointment.');
    }

    if (!appointment.canTransitionTo('cancelled')) {
      throw new ValidationError(
        `Cannot cancel appointment with current status '${appointment.status}'. Only scheduled, confirmed, or in-progress appointments can be cancelled.`
      );
    }

    const cancelReason =
      typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim().slice(0, 500)
        : 'Cancelled by participant';

    appointment.status = 'cancelled';
    appointment.cancellationReason = cancelReason;
    appointment.cancelledBy = req.user!.userId as any;
    appointment.cancelledAt = new Date();

    await appointment.save();

    res.json({
      message: 'Appointment cancelled successfully.',
      appointment,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * Transition appointment state (e.g. scheduled -> confirmed -> in_progress -> completed).
 */
router.post(
  '/:id/transition',
  authenticate,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      assertValidObjectId(req.params.id);
      const { status: targetStatus, notes } = req.body;

      if (!targetStatus || !ALLOWED_STATUSES.includes(targetStatus)) {
        throw new ValidationError('A valid target status is required.');
      }

      const appointment = await Appointment.findById(req.params.id);
      if (!appointment) {
        throw new NotFoundError('Appointment not found.');
      }

      if (req.user!.role === 'patient') {
        throw new AuthorizationError('Patients cannot advance appointment clinical states.');
      }

      const isAssignedDoctor =
        appointment.doctorId === req.user!.userId || appointment.doctorName === req.user!.name;
      const isAdmin = req.user!.role === 'admin';

      if (!isAssignedDoctor && !isAdmin) {
        throw new AuthorizationError("You do not have permission to modify another doctor's appointment.");
      }

      if (!appointment.canTransitionTo(targetStatus as AppointmentStatus)) {
        throw new ValidationError(
          `Illegal state transition from '${appointment.status}' to '${targetStatus}'.`
        );
      }

      appointment.status = targetStatus as AppointmentStatus;
      if (typeof notes === 'string' && notes.trim()) {
        appointment.notes = notes.trim().slice(0, 2000);
      }
      if (targetStatus === 'completed') {
        appointment.completedAt = new Date();
      }

      await appointment.save();

      res.json({
        message: `Appointment state transitioned to '${targetStatus}'.`,
        appointment,
      });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
