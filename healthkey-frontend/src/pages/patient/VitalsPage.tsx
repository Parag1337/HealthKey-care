import { useCallback, useEffect, useMemo, useState } from 'react';
import { Bluetooth, Copy, Cpu, HeartPulse, RefreshCw, Unplug } from 'lucide-react';
import { getErrorMessage, vitalsAPI } from '../../lib/api';
import { Esp32Device, Vital } from '../../types';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/Card';
import { SkeletonList } from '../../components/ui/Skeleton';
import { EmptyState, ErrorState } from '../../components/ui/Feedback';
import { formatDateTime } from '../../lib/format';
import { Button } from '../../components/ui/Button';
import { Field, Input } from '../../components/ui/Field';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer
} from 'recharts';

const ESP32_BLE_SERVICE = '4fafc201-1fb5-459e-8fcc-c5c9c331914b';
const ESP32_PAIR_CONFIG = 'beb5483e-36e1-4688-b7f5-ea07361b26a8';

interface BluetoothCharacteristicLike {
  writeValue(value: ArrayBuffer): Promise<void>;
}

interface BluetoothServiceLike {
  getCharacteristic(characteristic: string): Promise<BluetoothCharacteristicLike>;
}

interface BluetoothRemoteGattLike {
  connected: boolean;
  connect(): Promise<BluetoothRemoteGattLike>;
  getPrimaryService(service: string): Promise<BluetoothServiceLike>;
  disconnect(): void;
}

interface BluetoothDeviceLike {
  gatt?: BluetoothRemoteGattLike;
}

interface BluetoothNavigatorLike {
  bluetooth?: {
    requestDevice(options: {
      filters: Array<{ namePrefix: string }>;
      optionalServices: string[];
    }): Promise<BluetoothDeviceLike>;
  };
}

function latestValue(v: Vital | undefined, key: keyof Vital): number | null {
  if (!v) return null;
  const val = v[key];
  return typeof val === 'number' ? val : null;
}

export const PatientVitalsPage = () => {
  const [vitals, setVitals] = useState<Vital[]>([]);
  const [devices, setDevices] = useState<Esp32Device[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [deviceName, setDeviceName] = useState('ESP32 Vitals Monitor');
  const [pairingCode, setPairingCode] = useState('');
  const [pairingExpiresAt, setPairingExpiresAt] = useState<number | null>(null);
  const [pairingSeconds, setPairingSeconds] = useState(0);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [bluetoothBusy, setBluetoothBusy] = useState(false);
  const [deviceActionError, setDeviceActionError] = useState('');
  const [copied, setCopied] = useState(false);
  const [backendUrl, setBackendUrl] = useState(
    (import.meta.env.VITE_DEVICE_SERVER_URL as string | undefined) || 'http://192.168.1.100:5000'
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [vitalsRes, devicesRes] = await Promise.all([
        vitalsAPI.getMyVitals(),
        vitalsAPI.getDevices()
      ]);
      setVitals(vitalsRes.data);
      setDevices(devicesRes.data);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const refresh = window.setInterval(load, 15000);
    return () => window.clearInterval(refresh);
  }, [load]);

  useEffect(() => {
    if (!pairingExpiresAt) return;
    const updateCountdown = () => {
      const remaining = Math.max(0, Math.ceil((pairingExpiresAt - Date.now()) / 1000));
      setPairingSeconds(remaining);
      if (remaining === 0) setPairingCode('');
    };
    updateCountdown();
    const timer = window.setInterval(updateCountdown, 1000);
    return () => window.clearInterval(timer);
  }, [pairingExpiresAt]);

  const startPairing = async () => {
    setPairingBusy(true);
    setDeviceActionError('');
    try {
      const res = await vitalsAPI.startDevicePairing(deviceName);
      setPairingCode(res.data.pairingCode);
      setPairingExpiresAt(Date.now() + res.data.expiresInSeconds * 1000);
      setCopied(false);
    } catch (err) {
      setDeviceActionError(getErrorMessage(err, 'Could not start device pairing.'));
    } finally {
      setPairingBusy(false);
    }
  };

  const copyCode = async () => {
    if (!pairingCode) return;
    await navigator.clipboard.writeText(pairingCode);
    setCopied(true);
  };

  const pairWithBluetooth = async () => {
    if (!pairingCode) {
      setDeviceActionError('Create a pairing code before connecting to the ESP32.');
      return;
    }

    const bluetoothNavigator = navigator as Navigator & BluetoothNavigatorLike;
    if (!bluetoothNavigator.bluetooth) {
      setDeviceActionError('Bluetooth provisioning is unavailable here. Use Chrome or Edge on Android/Desktop; Safari on iPhone does not support Web Bluetooth.');
      return;
    }

    setBluetoothBusy(true);
    setDeviceActionError('');

    let device: BluetoothDeviceLike | undefined;
    try {
      device = await bluetoothNavigator.bluetooth.requestDevice({
        filters: [{ namePrefix: 'HealthKey-' }],
        optionalServices: [ESP32_BLE_SERVICE]
      });

      if (!device.gatt) {
        throw new Error('The selected ESP32 does not expose Bluetooth GATT.');
      }

      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(ESP32_BLE_SERVICE);
      const characteristic = await service.getCharacteristic(ESP32_PAIR_CONFIG);
      let serverUrl = backendUrl.trim().replace(/\/+$/, '');
      if (!/^https?:\/\//i.test(serverUrl)) {
        throw new Error('Enter a backend URL beginning with http:// or https://.');
      }

      const payload = JSON.stringify({
        pairingCode,
        serverUrl,
        apiPath: '/api/vitals'
      });

      await characteristic.writeValue(new TextEncoder().encode(payload).buffer);
      setDeviceActionError('');
      window.setTimeout(() => load(), 2000);
    } catch (err) {
      setDeviceActionError(getErrorMessage(err, 'Bluetooth pairing could not be completed.'));
    } finally {
      if (device?.gatt?.connected) device.gatt.disconnect();
      setBluetoothBusy(false);
    }
  };

  const disconnectDevice = async (id: string) => {
    setDeviceActionError('');
    try {
      await vitalsAPI.disconnectDevice(id);
      setDevices((current) => current.filter((device) => device._id !== id));
    } catch (err) {
      setDeviceActionError(getErrorMessage(err, 'Could not disconnect the device.'));
    }
  };

  const chartData = useMemo(
    () =>
      [...vitals]
        .reverse()
        .slice(-20)
        .map((v) => ({
          time: formatDateTime(v.createdAt),
          heartRate: v.heartRate ?? null,
          spo2: v.spo2 ?? null
        })),
    [vitals]
  );

  const latest = vitals[0];

  const tiles = [
    { label: 'Heart Rate', value: latestValue(latest, 'heartRate'), unit: 'BPM', icon: '❤️' },
    { label: 'SpO₂', value: latestValue(latest, 'spo2'), unit: '%', icon: '🫁' },
    { label: 'Temperature', value: latestValue(latest, 'temperature'), unit: '°C', icon: '🌡' },
    { label: 'Blood Pressure', value: latest?.bloodPressure ? 'BP' : null, raw: latest?.bloodPressure, unit: 'mmHg', icon: '🩺' }
  ];

  return (
    <div className="space-y-5">
      <div>
        <h1 className="page-title">Vitals</h1>
        <p className="page-subtitle">Tracked readings from your connected sources.</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>ESP32 Device</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {deviceActionError && <ErrorState message={deviceActionError} />}

          <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
            <Field label="Device name" hint="Use a name you recognize, for example Bedroom monitor.">
              <Input
                value={deviceName}
                maxLength={80}
                onChange={(event) => setDeviceName(event.target.value)}
              />
            </Field>
            <Button onClick={startPairing} loading={pairingBusy} disabled={!deviceName.trim()}>
              <RefreshCw className="mr-1.5 h-4 w-4" />
              {pairingCode ? 'Create new code' : 'Pair ESP32'}
            </Button>
          </div>

          {pairingCode && (
            <div className="rounded-lg border border-brand-200 bg-brand-50 p-4">
              <p className="text-xs font-medium text-brand-700">ESP32 pairing code</p>
              <div className="mt-2 flex items-center gap-2">
                <span className="font-mono text-3xl font-bold tracking-[0.25em] text-brand-800">{pairingCode}</span>
                <Button variant="outline" size="icon" onClick={copyCode} aria-label="Copy pairing code">
                  <Copy className="h-4 w-4" />
                </Button>
              </div>
              <p className="mt-2 text-xs text-brand-700">
                {copied ? 'Copied.' : `Enter this code in your ESP32 setup within ${pairingSeconds} seconds.`}
              </p>
              <Field
                label="ESP32-reachable backend URL"
                hint="Use your PC LAN IP, not localhost. Example: http://192.168.1.25:5000"
                className="mt-3"
              >
                <Input
                  value={backendUrl}
                  onChange={(event) => setBackendUrl(event.target.value)}
                  placeholder="http://192.168.1.25:5000"
                />
              </Field>
              <Button className="mt-3" variant="secondary" onClick={pairWithBluetooth} loading={bluetoothBusy}>
                <Bluetooth className="mr-1.5 h-4 w-4" />
                Connect directly by Bluetooth
              </Button>
            </div>
          )}

          <div className="rounded-lg border border-ink-200 bg-ink-50 p-3 text-xs leading-5 text-ink-600">
            <p className="font-semibold text-ink-700">Direct Bluetooth setup</p>
            <ol className="mt-1 list-decimal space-y-0.5 pl-5">
              <li>Power on the ESP32 and advertise BLE name <code>HealthKey-ESP32-01</code>.</li>
              <li>Create Web Bluetooth service <code>4fafc201-1fb5-459e-8fcc-c5c9c331914b</code>.</li>
              <li>Write JSON to characteristic <code>beb5483e-36e1-4688-b7f5-ea07361b26a8</code>.</li>
              <li>The ESP32 reads <code>pairingCode</code> and <code>serverUrl</code>, then calls <code>/api/vitals/device/pair</code>.</li>
              <li>The ESP32 saves the returned <code>deviceKey</code> in NVS and sends readings with <code>x-device-key</code>.</li>
            </ol>
            <p className="mt-2">
              Web Bluetooth works in Chrome or Edge on Android/Desktop on <code>localhost</code> or HTTPS. Safari/iPhone and Firefox do not currently support this website-to-ESP32 flow.
            </p>
          </div>

          {devices.length > 0 ? (
            <div className="space-y-2">
              {devices.map((device) => (
                <div key={device._id} className="flex items-center justify-between gap-3 rounded-lg border border-ink-200 p-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="rounded-lg bg-emerald-50 p-2 text-emerald-700">
                      <Cpu className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-ink-800">{device.name}</p>
                      <p className="text-xs text-ink-400">
                        {device.deviceId || 'ESP32'} · {device.lastSeenAt ? `Last seen ${formatDateTime(device.lastSeenAt)}` : 'Connected'}
                      </p>
                    </div>
                  </div>
                  <Button variant="ghost" size="sm" onClick={() => disconnectDevice(device._id)}>
                    <Unplug className="mr-1 h-3.5 w-3.5" />
                    Disconnect
                  </Button>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-ink-400">No ESP32 device is connected yet.</p>
          )}
        </CardContent>
      </Card>

      {loading && <SkeletonList rows={3} />}
      {error && !loading && <ErrorState message={error} onRetry={load} />}
      {!loading && !error && vitals.length === 0 && (
        <EmptyState
          icon={<HeartPulse className="h-8 w-8" />}
          title="No vital readings yet"
          description="Readings from your devices and manual entries will show up here with history charts."
        />
      )}

      {!loading && !error && vitals.length > 0 && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {tiles.map((t) => (
              <Card key={t.label}>
                <CardContent className="text-center">
                  <p className="text-[10px] uppercase tracking-wide text-ink-400">{t.icon} {t.label}</p>
                  <p className="mt-1 text-2xl font-bold text-ink-800">
                    {t.raw ?? (t.value !== null ? t.value : '—')}
                    {t.value !== null && <span className="ml-0.5 text-xs font-normal text-ink-400">{t.unit}</span>}
                  </p>
                </CardContent>
              </Card>
            ))}
          </div>

          <Card>
            <CardHeader>
              <CardTitle>Recent Trends</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={chartData} margin={{ top: 5, right: 10, bottom: 5, left: -20 }}>
                    <CartesianGrid stroke="#e7e5e4" strokeDasharray="3 3" />
                    <XAxis dataKey="time" tick={{ fill: '#a8a29e', fontSize: 10 }} tickLine={false} />
                    <YAxis tick={{ fill: '#a8a29e', fontSize: 10 }} tickLine={false} />
                    <Tooltip
                      contentStyle={{ background: '#ffffff', border: '1px solid #e7e5e4', borderRadius: 8, fontSize: 12 }}
                      labelStyle={{ color: '#57534e' }}
                    />
                    <Line type="monotone" dataKey="heartRate" name="Heart rate" stroke="#10b981" strokeWidth={2} dot={false} />
                    <Line type="monotone" dataKey="spo2" name="SpO₂" stroke="#38bdf8" strokeWidth={2} dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>History</CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="divide-y divide-ink-200">
                {vitals.slice(0, 10).map((v) => (
                  <li key={v._id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                    <span className="text-ink-400">{formatDateTime(v.createdAt)}</span>
                    <span className="text-ink-700">
                      {[
                        v.heartRate ? `${v.heartRate} BPM` : null,
                        v.spo2 ? `SpO₂ ${v.spo2}%` : null,
                        v.temperature ? `${v.temperature}°C` : null,
                        v.bloodPressure || null
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
};