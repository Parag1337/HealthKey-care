import mongoose, { Schema, Document } from 'mongoose';

export interface DeviceDocument extends Document {
  patientId: mongoose.Types.ObjectId;
  deviceId: string;
  name: string;
  deviceKeyHash?: string;
  pairingCodeHash?: string;
  pairingExpiresAt?: Date;
  status: 'pairing' | 'paired';
  lastSeenAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const deviceSchema = new Schema<DeviceDocument>(
  {
    patientId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    deviceId: { type: String, trim: true, index: true },
    name: { type: String, trim: true, default: 'ESP32', maxlength: 80 },
    deviceKeyHash: { type: String, select: false },
    pairingCodeHash: { type: String, select: false },
    pairingExpiresAt: { type: Date },
    status: { type: String, enum: ['pairing', 'paired'], default: 'pairing', required: true },
    lastSeenAt: Date
  },
  { timestamps: true }
);

export default mongoose.model<DeviceDocument>('Device', deviceSchema);
