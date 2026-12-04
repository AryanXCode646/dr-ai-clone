import express, { Response, NextFunction } from 'express';
import crypto from 'crypto';
import mongoose from 'mongoose';
import Prescription, { IMedicationItem } from '../models/Prescription';
import Appointment from '../models/Appointment';
import User from '../models/User';
import { authenticate, AuthRequest } from '../middleware/auth';
import {
  ValidationError,
  NotFoundError,
  AuthorizationError,
} from '../errors/AppError';

const router = express.Router();

function validateMedications(medications: unknown): IMedicationItem[] {
  if (!Array.isArray(medications) || medications.length === 0) {
    throw new ValidationError('Prescription must include at least one medication item.');
  }
  if (medications.length > 25) {
    throw new ValidationError('Prescription cannot exceed 25 medication items.');
  }

  return medications.map((item: any, idx: number) => {
    if (!item || typeof item !== 'object') {
      throw new ValidationError(`Medication item at index ${idx} must be an object.`);
    }
    const { name, dosage, frequency, duration, instructions } = item;
    if (typeof name !== 'string' || !name.trim()) {
      throw new ValidationError(`Medication item at index ${idx} requires a valid name.`);
    }
    if (typeof dosage !== 'string' || !dosage.trim()) {
      throw new ValidationError(`Medication item '${name}' requires a valid dosage.`);
    }
    if (typeof frequency !== 'string' || !frequency.trim()) {
      throw new ValidationError(`Medication item '${name}' requires a valid frequency.`);
    }
    if (typeof duration !== 'string' || !duration.trim()) {
      throw new ValidationError(`Medication item '${name}' requires a valid duration.`);
    }
    if (instructions !== undefined && typeof instructions !== 'string') {
      throw new ValidationError(`Medication item '${name}' instructions must be a string.`);
    }

    return {
      name: name.trim().slice(0, 150),
      dosage: dosage.trim().slice(0, 80),
      frequency: frequency.trim().slice(0, 100),
      duration: duration.trim().slice(0, 80),
      instructions: typeof instructions === 'string' ? instructions.trim().slice(0, 300) : undefined,
    };
  });
}

/**
 * List prescriptions for the authenticated user (patient sees own; doctors see issued).
 */
router.get('/', authenticate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userRole = req.user!.role;
    const userId = req.user!.userId;

    const filter: any = {};
    if (userRole === 'patient') {
      filter.patient = userId;
    } else if (userRole === 'doctor') {
      filter.doctor = userId;
    }

    const prescriptions = await Prescription.find(filter)
      .sort({ issuedAt: -1 })
      .lean();

    res.json(prescriptions);
  } catch (error) {
    next(error);
  }
});

/**
 * Issue a prescription (Verified Doctors & Admins only).
 * Validates patient existence, doctor identity, appointment ownership, and medication items.
 * Always marks signingStatus as 'demo_unsigned'.
 */
router.post('/', authenticate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role === 'patient') {
      throw new AuthorizationError('Patients are not authorized to issue prescriptions.');
    }
    if (req.user!.role !== 'doctor' && req.user!.role !== 'admin') {
      throw new AuthorizationError('Only verified doctors or administrators may issue prescriptions.');
    }

    const {
      patientId,
      patientAge,
      patientGender,
      doctorSpecialty,
      doctorHospital,
      appointmentId,
      diagnosis,
      medications,
      advice,
      followUp,
    } = req.body;

    if (!patientId || typeof patientId !== 'string' || !mongoose.Types.ObjectId.isValid(patientId)) {
      throw new ValidationError('A valid patientId is required.');
    }
    if (typeof diagnosis !== 'string' || !diagnosis.trim()) {
      throw new ValidationError('Clinical diagnosis is required.');
    }
    if (typeof advice !== 'string' || !advice.trim()) {
      throw new ValidationError('Physician advice / recommendations are required.');
    }

    const validatedMeds = validateMedications(medications);

    // Authoritative patient lookup
    const patient = await User.findById(patientId).select('name role isActive').lean();
    if (!patient || patient.isActive === false) {
      throw new NotFoundError('Target patient account not found.');
    }
    if (patient.role !== 'patient') {
      throw new ValidationError('Prescriptions may only be issued for patient accounts.');
    }

    // Authoritative issuer lookup
    const issuer = await User.findById(req.user!.userId).select('name role specialty isActive').lean();
    if (!issuer || issuer.isActive === false) {
      throw new AuthorizationError('Issuing provider account is not active.');
    }

    // Optional appointment association check
    if (appointmentId !== undefined && appointmentId !== null && appointmentId !== '') {
      if (typeof appointmentId !== 'string' || !mongoose.Types.ObjectId.isValid(appointmentId)) {
        throw new ValidationError('Invalid appointmentId.');
      }
      const appointment = await Appointment.findById(appointmentId);
      if (!appointment) {
        throw new NotFoundError('Referenced appointment not found.');
      }
      if (appointment.patient.toString() !== patient._id.toString()) {
        throw new ValidationError('Referenced appointment does not belong to the specified patient.');
      }
      const isAssignedDoctor =
        appointment.doctorId === req.user!.userId || appointment.doctorName === issuer.name;
      if (req.user!.role !== 'admin' && !isAssignedDoctor) {
        throw new AuthorizationError('You cannot issue a prescription for another doctor\'s appointment.');
      }
    }

    const secureHex = crypto.randomBytes(4).toString('hex').toUpperCase();
    const prescriptionId = `RX-${secureHex.slice(0, 4)}-${secureHex.slice(4)}`;

    const prescription = new Prescription({
      prescriptionId,
      patient: patient._id,
      patientName: patient.name,
      patientAge:
        typeof patientAge === 'string' || typeof patientAge === 'number' ? patientAge : undefined,
      patientGender: typeof patientGender === 'string' ? patientGender.trim().slice(0, 40) : undefined,
      doctor: req.user!.userId,
      doctorName: issuer.name,
      doctorSpecialty:
        issuer.specialty ||
        (typeof doctorSpecialty === 'string' && doctorSpecialty.trim()
          ? doctorSpecialty.trim().slice(0, 120)
          : 'General Telehealth'),
      doctorHospital:
        typeof doctorHospital === 'string' && doctorHospital.trim()
          ? doctorHospital.trim().slice(0, 150)
          : 'Dr.AI Telehealth Network (Demo)',
      appointmentRef: appointmentId || undefined,
      diagnosis: diagnosis.trim().slice(0, 500),
      medications: validatedMeds,
      advice: advice.trim().slice(0, 2000),
      followUp: typeof followUp === 'string' ? followUp.trim().slice(0, 300) : undefined,
      status: 'issued',
      signingStatus: 'demo_unsigned',
      issuedAt: new Date(),
    });

    await prescription.save();

    if (appointmentId) {
      await Appointment.findByIdAndUpdate(appointmentId, {
        prescriptionRef: prescription._id,
      });
    }

    res.status(201).json(prescription);
  } catch (error) {
    next(error);
  }
});

/**
 * Get prescription by ID or secure Rx ID with ownership check.
 */
router.get('/:id', authenticate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const idParam = req.params.id;
    const isObjectId = /^[0-9a-fA-F]{24}$/.test(idParam);
    const isRxId = /^RX-[0-9A-F]{4}-[0-9A-F]{4}$/.test(idParam);

    if (!isObjectId && !isRxId) {
      throw new ValidationError('Invalid prescription identifier format.');
    }

    const query = isObjectId ? { _id: idParam } : { prescriptionId: idParam };
    const prescription = await Prescription.findOne(query);
    if (!prescription) {
      throw new NotFoundError('Prescription record not found.');
    }

    const isPatient = prescription.patient.toString() === req.user!.userId;
    const isDoctor = prescription.doctor.toString() === req.user!.userId;
    const isAdmin = req.user!.role === 'admin';

    if (!isPatient && !isDoctor && !isAdmin) {
      throw new AuthorizationError('You do not have permission to view this prescription.');
    }

    res.json(prescription);
  } catch (error) {
    next(error);
  }
});

export default router;
