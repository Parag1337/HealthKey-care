import 'dotenv/config';
import mongoose from 'mongoose';
import User from '../src/models/User.js';
import PatientProfile from '../src/models/PatientProfile.js';
import DoctorProfile from '../src/models/DoctorProfile.js';
import AccessRequest from '../src/models/AccessRequest.js';
import Vital from '../src/models/Vital.js';
import Appointment from '../src/models/Appointment.js';
import Prescription from '../src/models/Prescription.js';

await mongoose.connect(process.env.MONGO_URI!);

const patients = await Promise.all([
  User.findOne({ email: 'aarav.sharma@gmail.com' }),
  User.findOne({ email: 'meera.patel@gmail.com' }),
  User.findOne({ email: 'rohan.mehta@gmail.com' })
]);

const doctors = await Promise.all([
  User.findOne({ email: 'dr.ananya.rao@gmail.com' }),
  User.findOne({ email: 'dr.vikram.singh@gmail.com' }),
  User.findOne({ email: 'dr.neha.kapoor@gmail.com' })
]);

if (patients.some((user) => !user) || doctors.some((user) => !user)) {
  throw new Error('Demo accounts are missing. Create the Gmail accounts first.');
}

const [aarav, meera, rohan] = patients as any[];
const [ananya, vikram, neha] = doctors as any[];

await PatientProfile.bulkWrite([
  {
    updateOne: {
      filter: { userId: aarav._id },
      update: { $set: { dateOfBirth: new Date('1994-06-18'), sex: 'male', gender: 'Male', city: 'Pune', bloodGroup: 'O+', allergies: ['Penicillin'], emergencyContact: { name: 'Priya Sharma', phone: '9876543210', relationship: 'Sister' } } },
      upsert: true
    }
  },
  {
    updateOne: {
      filter: { userId: meera._id },
      update: { $set: { dateOfBirth: new Date('1989-11-02'), sex: 'female', gender: 'Female', city: 'Mumbai', bloodGroup: 'A+', allergies: ['Dust'], emergencyContact: { name: 'Kiran Patel', phone: '9876501234', relationship: 'Spouse' } } },
      upsert: true
    }
  },
  {
    updateOne: {
      filter: { userId: rohan._id },
      update: { $set: { dateOfBirth: new Date('1997-03-25'), sex: 'male', gender: 'Male', city: 'Bengaluru', bloodGroup: 'B+', allergies: ['Peanuts'], emergencyContact: { name: 'Sunita Mehta', phone: '9898989898', relationship: 'Mother' } } },
      upsert: true
    }
  }
]);

await DoctorProfile.bulkWrite([
  { updateOne: { filter: { userId: ananya._id }, update: { $set: { professionalTitle: 'Dr.', specialization: 'Cardiology', qualifications: ['MBBS', 'MD Cardiology'], yearsOfExperience: 12, clinic: { name: 'City Heart Hospital', city: 'Pune', phone: '02040001234' }, consultationFee: 800, consultationTypes: ['in_person', 'online'], verificationStatus: 'verified' } }, upsert: true } },
  { updateOne: { filter: { userId: vikram._id }, update: { $set: { professionalTitle: 'Dr.', specialization: 'Neurology', qualifications: ['MBBS', 'DM Neurology'], yearsOfExperience: 15, clinic: { name: 'Metro Neuro Centre', city: 'Mumbai', phone: '02240005678' }, consultationFee: 1000, consultationTypes: ['in_person', 'online'], verificationStatus: 'verified' } }, upsert: true } },
  { updateOne: { filter: { userId: neha._id }, update: { $set: { professionalTitle: 'Dr.', specialization: 'General Medicine', qualifications: ['MBBS', 'MD Internal Medicine'], yearsOfExperience: 8, clinic: { name: 'HealthKey Clinic', city: 'Bengaluru', phone: '08040007890' }, consultationFee: 600, consultationTypes: ['in_person', 'online'], verificationStatus: 'verified' } }, upsert: true } }
]);

const assignments = [
  [aarav, ananya], [meera, ananya], [meera, vikram], [rohan, vikram], [aarav, neha], [rohan, neha]
];

const now = new Date();
const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

for (const [patient, doctor] of assignments) {
  await AccessRequest.updateOne(
    { patientId: patient._id, doctorId: doctor._id },
    { $set: { permissions: { records: true, prescriptions: true, vitals: true }, status: 'approved', requester: patient._id, approver: doctor._id, requestedHours: 720, requestedAt: now, approvedAt: now, decidedAt: now, expiresAt } },
    { upsert: true }
  );
}

await Vital.deleteMany({ patientId: { $in: [aarav._id, meera._id, rohan._id] } });
const vitalSamples = [
  [aarav, 72, 98, '118/76', 36.6, 92],
  [aarav, 76, 97, '120/78', 36.8, 95],
  [meera, 68, 99, '112/74', 36.4, 88],
  [meera, 71, 98, '116/75', 36.5, 91],
  [rohan, 84, 96, '128/82', 37.0, 105],
  [rohan, 80, 97, '124/80', 36.7, 102]
];

await Vital.insertMany(vitalSamples.map(([patient, heartRate, spo2, bloodPressure, temperature, glucose], index) => ({
  patientId: (patient as any)._id,
  heartRate,
  spo2,
  bloodPressure,
  temperature,
  glucose,
  data: { source: 'Demo patient monitor', sample: index + 1 },
  createdAt: new Date(now.getTime() - (6 - index) * 24 * 60 * 60 * 1000)
})));

await Prescription.deleteMany({ patientId: { $in: [aarav._id, meera._id, rohan._id] } });
await Prescription.insertMany([
  { patientId: aarav._id, doctorId: ananya._id, diagnosis: 'Essential hypertension', medicines: [{ name: 'Amlodipine', dosage: '5 mg', frequency: 'Once daily', duration: '30 days', instructions: 'Take in the morning' }], notes: 'Monitor blood pressure weekly.' },
  { patientId: meera._id, doctorId: vikram._id, diagnosis: 'Migraine without aura', medicines: [{ name: 'Paracetamol', dosage: '500 mg', frequency: 'When required', duration: '7 days', instructions: 'Take only after meals' }], notes: 'Reduce screen exposure and maintain regular sleep.' },
  { patientId: rohan._id, doctorId: neha._id, diagnosis: 'Vitamin D deficiency', medicines: [{ name: 'Cholecalciferol', dosage: '60000 IU', frequency: 'Once weekly', duration: '8 weeks', instructions: 'Take after a fatty meal' }], notes: 'Repeat vitamin D test after treatment.' }
]);

const appointments = [
  { patientId: aarav._id, doctorId: ananya._id, date: '2026-12-14', startTime: '09:30', endTime: '10:00', status: 'confirmed', reason: 'Blood pressure review', appointmentType: 'in_person' },
  { patientId: meera._id, doctorId: vikram._id, date: '2026-12-15', startTime: '11:00', endTime: '11:30', status: 'confirmed', reason: 'Migraine consultation', appointmentType: 'online' },
  { patientId: rohan._id, doctorId: neha._id, date: '2026-12-16', startTime: '10:30', endTime: '11:00', status: 'confirmed', reason: 'Follow-up and vitamin review', appointmentType: 'in_person' }
];

await Appointment.deleteMany({ patientId: { $in: [aarav._id, meera._id, rohan._id] } });
await Appointment.insertMany(appointments.map((item) => ({ ...item, slotKey: `${item.doctorId}:${item.date}:${item.startTime}` })));

console.log('Seeded demo patient profiles, vitals, prescriptions, appointments, and doctor access.');
await mongoose.disconnect();
