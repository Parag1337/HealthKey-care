import express from 'express';
import { z } from 'zod';
import crypto from 'crypto';
import Vital from '../models/Vital.js';
import Device from '../models/Device.js';
import { auth, AuthRequest, authorize } from '../middleware/auth.js';
import { requirePatientAccess } from '../middleware/access.js';

const router = express.Router();

const vitalSchema = z.object({
  heartRate: z.number().min(20).max(300).optional(),
  spo2: z.number().min(0).max(100).optional(),
  bloodPressure: z.string().max(30).optional(),
  temperature: z.number().min(30).max(45).optional(),
  glucose: z.number().min(0).max(1000).optional(),
  deviceId: z.string().min(1).max(100).optional(),
  data: z.record(z.unknown()).optional()
});

const hashSecret = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
const randomCode = () => crypto.randomInt(100000, 1000000).toString();
const randomDeviceKey = () => crypto.randomBytes(32).toString('hex');

router.post('/devices/pair/start', auth, authorize('patient'), async (req: AuthRequest, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) : 'ESP32';
  const pairingCode = randomCode();

  await Device.updateMany(
    { patientId: req.user!._id, status: 'pairing' },
    { $unset: { pairingCodeHash: '', pairingExpiresAt: '' } }
  );

  const device = await Device.create({
    patientId: req.user!._id,
    name: name || 'ESP32',
    pairingCodeHash: hashSecret(pairingCode),
    pairingExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
    status: 'pairing'
  });

  res.status(201).json({
    pairingCode,
    expiresInSeconds: 600,
    deviceId: String(device._id)
  });
});

router.post('/device/pair', async (req, res) => {
  const schema = z.object({
    pairingCode: z.string().regex(/^\d{6}$/),
    deviceId: z.string().trim().min(1).max(100)
  });
  const validated = schema.parse(req.body);
  const device = await Device.findOne({
    pairingCodeHash: hashSecret(validated.pairingCode),
    pairingExpiresAt: { $gt: new Date() },
    status: 'pairing'
  }).select('+pairingCodeHash');

  if (!device) {
    return res.status(404).json({ message: 'Pairing code is invalid or expired.' });
  }

  const deviceKey = randomDeviceKey();
  const existing = await Device.findOne({ patientId: device.patientId, deviceId: validated.deviceId });
  if (existing && existing.status === 'paired') {
    existing.deviceKeyHash = hashSecret(deviceKey);
    existing.name = device.name;
    existing.status = 'paired';
    existing.lastSeenAt = new Date();
    existing.pairingCodeHash = undefined;
    existing.pairingExpiresAt = undefined;
    await existing.save();
    await Device.deleteOne({ _id: device._id });
  } else {
    device.deviceId = validated.deviceId;
    device.deviceKeyHash = hashSecret(deviceKey);
    device.status = 'paired';
    device.lastSeenAt = new Date();
    device.pairingCodeHash = undefined;
    device.pairingExpiresAt = undefined;
    await device.save();
  }

  res.json({
    message: 'ESP32 paired successfully.',
    deviceKey,
    deviceId: validated.deviceId
  });
});

router.get('/devices', auth, authorize('patient'), async (req: AuthRequest, res) => {
  const devices = await Device.find({ patientId: req.user!._id, status: 'paired' })
    .sort({ updatedAt: -1 })
    .select('-deviceKeyHash -pairingCodeHash');
  res.json(devices);
});

router.delete('/devices/:id', auth, authorize('patient'), async (req: AuthRequest, res) => {
  const result = await Device.deleteOne({ _id: req.params.id, patientId: req.user!._id });
  if (!result.deletedCount) {
    return res.status(404).json({ message: 'Device not found.' });
  }
  res.json({ message: 'Device disconnected.' });
});

router.post('/device/ingest', async (req, res) => {
  const deviceKey = req.header('x-device-key');
  if (!deviceKey) {
    return res.status(401).json({ message: 'ESP32 device key is required.' });
  }

  const device = await Device.findOne({
    deviceKeyHash: hashSecret(deviceKey),
    status: 'paired'
  }).select('+deviceKeyHash');

  if (!device) {
    return res.status(401).json({ message: 'Invalid ESP32 device key.' });
  }

  const validated = vitalSchema.parse(req.body);
  const vital = await Vital.create({
    ...validated,
    deviceId: validated.deviceId || device.deviceId,
    patientId: device.patientId
  });

  device.lastSeenAt = new Date();
  await device.save();
  res.status(201).json(vital);
});

router.post('/ingest', auth, authorize('patient'), async (req: AuthRequest, res) => {
  try {
    const validated = vitalSchema.parse(req.body);
    const vital = await Vital.create({
      ...validated,
      patientId: req.user!._id
    });
    res.status(201).json(vital);
  } catch (err: any) {
    res.status(400).json({ message: err.message || 'Failed to ingest vital' });
  }
});

router.get('/my', auth, authorize('patient'), async (req: AuthRequest, res) => {
  try {
    const vitals = await Vital.find({ patientId: req.user!._id }).sort({ createdAt: -1 }).limit(50);
    res.json(vitals);
  } catch (err: any) {
    res.status(500).json({ message: err.message });
  }
});

router.get('/patient/:patientId', auth, requirePatientAccess('vitals'), async (req: AuthRequest, res) => {
  try {
    const vitals = await Vital.find({ patientId: req.params.patientId }).sort({ createdAt: -1 }).limit(50);
    res.json(vitals);
  } catch (err: any) {
    res.status(500).json({ message: err.message });
  }
});

router.post('/patient/:patientId/ingest', auth, authorize('doctor'), requirePatientAccess('vitals'), async (req: AuthRequest, res) => {
  try {
    const validated = vitalSchema.parse(req.body);
    const vital = await Vital.create({
      ...validated,
      patientId: req.params.patientId,
      deviceId: validated.deviceId || 'doctor-live-reading'
    });
    res.status(201).json(vital);
  } catch (err: any) {
    res.status(400).json({ message: err.message || 'Failed to update patient vitals' });
  }
});

export default router;