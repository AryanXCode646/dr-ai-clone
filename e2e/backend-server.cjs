const path = require('node:path');
const crypto = require('node:crypto');

// Ensure backend env is isolated before importing compiled backend modules
process.env.NODE_ENV = 'test';
process.env.PORT = process.env.E2E_BACKEND_PORT || '5000';
process.env.DEMO_MODE = 'false';
process.env.EMERGENCY_REGION = process.env.EMERGENCY_REGION || 'IN';
process.env.JWT_SECRET =
  process.env.E2E_JWT_SECRET || crypto.randomBytes(32).toString('hex');
process.env.CORS_ORIGIN = 'http://127.0.0.1:4173,http://localhost:4173';
// Ensure no external OpenAI key is leaked or used accidentally during E2E
delete process.env.OPENAI_API_KEY;

const backendRoot = path.resolve(__dirname, '..', 'dr-ai-backend');
const mongoose = require(path.join(backendRoot, 'node_modules', 'mongoose'));
const { MongoMemoryServer } = require(
  path.join(backendRoot, 'node_modules', 'mongodb-memory-server')
);

const { app } = require(path.join(backendRoot, 'dist', 'app.js'));
const User = require(path.join(backendRoot, 'dist', 'models', 'User.js')).default;
const Doctor = require(path.join(backendRoot, 'dist', 'models', 'Doctor.js')).default;
const Appointment = require(
  path.join(backendRoot, 'dist', 'models', 'Appointment.js')
).default;
const Prescription = require(
  path.join(backendRoot, 'dist', 'models', 'Prescription.js')
).default;
const { SEED_DOCTORS } = require(path.join(backendRoot, 'dist', 'seed', 'seed.js'));

const PORT = parseInt(process.env.PORT, 10);

async function seedSyntheticData() {
  for (const docData of SEED_DOCTORS) {
    await Doctor.findOneAndUpdate({ id: docData.id }, docData, {
      upsert: true,
      returnDocument: 'after',
    });
  }

  const patientA = await User.create({
    name: 'E2E Patient Alice',
    email: 'alice.patient@e2e.local',
    password: 'Password123!',
    role: 'patient',
    phone: '+1 (555) 100-0001',
    bloodGroup: 'O+',
    location: 'Test City, CA',
    allergies: ['Peanuts'],
    chronicConditions: ['Seasonal Allergies'],
    isVerified: true,
    isDemo: false,
  });

  const patientB = await User.create({
    name: 'E2E Patient Bob',
    email: 'bob.patient@e2e.local',
    password: 'Password123!',
    role: 'patient',
    phone: '+1 (555) 100-0002',
    bloodGroup: 'A-',
    location: 'Test City, NY',
    isVerified: true,
    isDemo: false,
  });

  const doctorA = await User.create({
    name: 'Dr. Sarah Johnson, MD',
    email: 'sarah.doctor@e2e.local',
    password: 'Password123!',
    role: 'doctor',
    specialty: 'General Physician & Telehealth',
    licenseNumber: 'E2E-MD-1001',
    isVerified: true,
    isDemo: false,
  });

  const doctorB = await User.create({
    name: 'Dr. Michael Chen, MD, FACC',
    email: 'michael.doctor@e2e.local',
    password: 'Password123!',
    role: 'doctor',
    specialty: 'Cardiologist & Vascular Care',
    licenseNumber: 'E2E-MD-1002',
    isVerified: true,
    isDemo: false,
  });

  await Doctor.findOneAndUpdate({ id: 'doc-1' }, { $set: { userId: doctorA._id } });
  await Doctor.findOneAndUpdate({ id: 'doc-2' }, { $set: { userId: doctorB._id } });

  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const startA = new Date(
    Date.UTC(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth(), tomorrow.getUTCDate(), 15, 0, 0)
  );
  const endA = new Date(startA.getTime() + 30 * 60 * 1000);

  const aptA = await Appointment.create({
    patient: patientA._id,
    patientName: patientA.name,
    patientEmail: patientA.email,
    doctorId: 'doc-1',
    doctorAccountId: doctorA._id,
    doctorName: doctorA.name,
    doctorSpecialty: doctorA.specialty,
    doctorFee: 49,
    scheduledStart: startA,
    scheduledEnd: endA,
    dateStr: 'Tomorrow',
    timeStr: '3:00 PM',
    type: 'video',
    status: 'scheduled',
    reason: 'Synthetic follow-up consultation',
    meetingRoomId: 'room-e2e-' + crypto.randomBytes(4).toString('hex'),
  });

  await Prescription.create({
    prescriptionId: 'RX-E2E1-0001',
    patient: patientA._id,
    patientName: patientA.name,
    doctor: doctorA._id,
    doctorName: doctorA.name,
    doctorSpecialty: doctorA.specialty,
    doctorHospital: 'Dr.AI E2E Test Clinic',
    appointmentRef: aptA._id,
    diagnosis: 'Synthetic seasonal allergic rhinitis',
    medications: [
      {
        name: 'Cetirizine',
        dosage: '10 mg',
        frequency: 'Once daily',
        duration: '14 days',
        instructions: 'Take in the evening (synthetic test record).',
      },
    ],
    advice: 'Hydrate and avoid known allergens. Synthetic E2E test record only.',
    status: 'issued',
    signingStatus: 'demo_unsigned',
  });
}

async function main() {
  const mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  await seedSyntheticData();

  const server = app.listen(PORT, '127.0.0.1', () => {
    console.log(`[e2e-backend] Listening on http://127.0.0.1:${PORT}`);
  });

  const shutdown = async () => {
    server.close(async () => {
      try {
        if (mongoose.connection.readyState !== 0) {
          await mongoose.connection.close();
        }
      } finally {
        await mongod.stop();
        process.exit(0);
      }
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[e2e-backend] Failed to start:', err);
  process.exit(1);
});
