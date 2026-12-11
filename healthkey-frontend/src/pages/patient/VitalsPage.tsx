// @ts-nocheck
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bluetooth, Copy, Cpu, Download, HeartPulse, RefreshCw, Thermometer, Unplug, Usb } from 'lucide-react';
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
  writeValue?(value: ArrayBuffer): Promise<void>;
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

interface LiveReading {
  time: string;
  timestamp: number;
  heartRate: number | null;
  temperature: number | null;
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
  const [liveSource, setLiveSource] = useState<'usb' | 'bluetooth'>('usb');
  const [liveConnected, setLiveConnected] = useState(false);
  const [liveBusy, setLiveBusy] = useState(false);
  const [liveError, setLiveError] = useState('');
  const [liveReadings, setLiveReadings] = useState<LiveReading[]>([]);

  const bluetoothDeviceRef = useRef<BluetoothDeviceLike | null>(null);
  const liveCharacteristicRef = useRef<LiveCharacteristicLike | null>(null);
  const liveBufferRef = useRef('');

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

      if (!characteristic.writeValue) {
        throw new Error('The selected ESP32 pairing characteristic is not writable.');
      }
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

  const addLiveReading = useCallback((payload: unknown) => {
    if (!payload || typeof payload !== 'object') return;
    const data = payload as { heartRate?: unknown; temperature?: unknown };
    const heartRate = typeof data.heartRate === 'number' && Number.isFinite(data.heartRate)
      ? data.heartRate
      : null;
    const temperature = typeof data.temperature === 'number' && Number.isFinite(data.temperature)
      ? data.temperature
      : null;
    if (heartRate === null && temperature === null) return;

    const now = new Date();
    setLiveReadings((current) => [
      ...current,
      {
        time: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        timestamp: now.getTime(),
        heartRate,
        temperature
      }
    ].slice(-120));
  }, []);

  const disconnectLiveDevice = useCallback(async () => {
    try {
      if (liveCharacteristicRef.current) {
        await liveCharacteristicRef.current.stopNotifications();
      }
      if (bluetoothDeviceRef.current?.gatt?.connected) {
        bluetoothDeviceRef.current.gatt.disconnect();
      }
    } catch {
      // The browser may already have released the device.
    }
    liveCharacteristicRef.current = null;
    bluetoothDeviceRef.current = null;
    liveBufferRef.current = '';
    setLiveConnected(false);
  }, []);

  const connectLiveDevice = async () => {
    setLiveBusy(true);
    setLiveError('');

    try {
      const bluetoothNavigator = navigator as Navigator & BluetoothNavigatorLike;
      if (!bluetoothNavigator.bluetooth) {
        throw new Error('Web Bluetooth is unavailable. Use Chrome or Edge on HTTPS or localhost.');
      }
      const device = await bluetoothNavigator.bluetooth.requestDevice({
        filters: [{ namePrefix: 'HealthKey-' }],
        optionalServices: [ESP32_BLE_SERVICE]
      });
      if (!device.gatt) throw new Error('The selected ESP32 does not expose Bluetooth GATT.');
      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(ESP32_BLE_SERVICE);
      const characteristic = await service.getCharacteristic(ESP32_PAIR_CONFIG) as LiveCharacteristicLike;
      await characteristic.startNotifications();

      const notificationListener = (event: Event) => {
        const source = event.currentTarget as LiveCharacteristicLike | null;
        if (!source?.value) return;
        try {
          const text = new TextDecoder().decode(source.value);
          addLiveReading(JSON.parse(text));
        } catch {
          // Ignore malformed BLE notifications.
        }
      };
      characteristic.addEventListener('characteristicvaluechanged', notificationListener);

      bluetoothDeviceRef.current = device;
      liveCharacteristicRef.current = characteristic;
      setLiveConnected(true);
    } catch (err) {
      setLiveError(getErrorMessage(err, 'Could not connect to the ESP32.'));
    } finally {
      setLiveBusy(false);
    }
  };

  const downloadLiveData = () => {
    if (liveReadings.length === 0) return;
    const escapeCsv = (value: string | number | null) => {
      if (value === null) return '';
      return `"${String(value).replace(/"/g, '""')}"`;
    };
    const rows = [
      ['Timestamp', 'Heart Rate (BPM)', 'Temperature (C)'],
      ...liveReadings.map((reading) => [
        new Date(reading.timestamp).toISOString(),
        reading.heartRate,
        reading.temperature
      ])
    ];
    const csv = rows.map((row) => row.map(escapeCsv).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `healthkey-live-data-${new Date().toISOString().slice(0, 10)}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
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

  const liveChartData = useMemo(
    () => liveReadings.map((reading) => ({
      time: reading.time,
      heartRate: reading.heartRate,
      temperature: reading.temperature
    })),
    [liveReadings]
  );

  const latest = vitals[0];

  const tiles = [
    { label: 'Heart Rate', value: latestValue(latest, 'heartRate'), unit: 'BPM', icon: '❤️' },
    { label: 'SpO₂', value: latestValue(latest, 'spo2'), unit: '%', icon: '🫁' },
    { label: 'Temperature', value: latestValue(latest, 'temperature'), unit: '°C', icon: '🌡' },
    { label: 'Blood Pressure', value: latest?.bloodPressure ? 'BP' : null, raw: latest?.bloodPressure, unit: 'mmHg', icon: '🩺' }
  ];

  const liveStats = useMemo(() => {
    const heartRates = liveReadings.map((reading) => reading.heartRate).filter((value): value is number => value !== null);
    const temperatures = liveReadings.map((reading) => reading.temperature).filter((value): value is number => value !== null);
    const average = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
    const min = (values: number[]) => values.length ? Math.min(...values) : null;
    const max = (values: number[]) => values.length ? Math.max(...values) : null;
    return {
      heartRate: {
        latest: heartRates.length ? heartRates[heartRates.length - 1] : null,
        average: average(heartRates),
        min: min(heartRates),
        max: max(heartRates)
      },
      temperature: {
        latest: temperatures.length ? temperatures[temperatures.length - 1] : null,
        average: average(temperatures),
        min: min(temperatures),
        max: max(temperatures)
      }
    };
  }, [liveReadings]);

  useEffect(() => {
    return () => {
      void disconnectLiveDevice();
    };
  }, [disconnectLiveDevice]);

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
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <CardTitle>Live Data</CardTitle>
                  <p className="mt-1 text-xs text-ink-400">Stream heart rate and temperature directly from the ESP32.</p>
                </div>
                <span className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold ${liveConnected ? 'bg-emerald-50 text-emerald-700' : 'bg-ink-100 text-ink-500'}`}>
                  <span className={`h-2 w-2 rounded-full ${liveConnected ? 'animate-pulse bg-emerald-500' : 'bg-ink-300'}`} />
                  {liveConnected ? 'Connected' : 'Disconnected'}
                </span>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {liveError && <ErrorState message={liveError} />}

              <div className="grid gap-3 sm:grid-cols-[minmax(180px,260px)_auto_auto] sm:items-end">
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium text-ink-700">Connection type</span>
                  <select
                    value={liveSource}
                    disabled={liveConnected || liveBusy}
                    onChange={(event) => setLiveSource(event.target.value as 'usb' | 'bluetooth')}
                    className="h-10 w-full rounded-lg border border-ink-300 bg-white px-3 text-sm text-ink-800 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
                  >
                    <option value="usb">USB / COM port</option>
                    <option value="bluetooth">Bluetooth</option>
                  </select>
                </label>

                {liveConnected ? (
                  <Button variant="outline" onClick={disconnectLiveDevice}>
                    <Unplug className="mr-1.5 h-4 w-4" />
                    Disconnect
                  </Button>
                ) : (
                  <Button onClick={connectLiveDevice} loading={liveBusy}>
                    {liveSource === 'usb' ? <Usb className="mr-1.5 h-4 w-4" /> : <Bluetooth className="mr-1.5 h-4 w-4" />}
                    {liveSource === 'usb' ? 'Choose USB port' : 'Choose Bluetooth device'}
                  </Button>
                )}

                <Button variant="secondary" onClick={downloadLiveData} disabled={liveReadings.length === 0}>
                  <Download className="mr-1.5 h-4 w-4" />
                  Download CSV
                </Button>
              </div>

              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <Card>
                  <CardContent>
                    <p className="stat-label"><HeartPulse className="mr-1 inline h-3.5 w-3.5" />Heart rate</p>
                    <p className="mt-1 text-2xl font-bold text-ink-800">
                      {liveStats.heartRate.latest?.toFixed(0) ?? '—'}
                      {liveStats.heartRate.latest !== null && <span className="ml-1 text-xs font-normal text-ink-400">BPM</span>}
                    </p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent>
                    <p className="stat-label"><Thermometer className="mr-1 inline h-3.5 w-3.5" />Temperature</p>
                    <p className="mt-1 text-2xl font-bold text-ink-800">
                      {liveStats.temperature.latest?.toFixed(2) ?? '—'}
                      {liveStats.temperature.latest !== null && <span className="ml-1 text-xs font-normal text-ink-400">°C</span>}
                    </p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent>
                    <p className="stat-label">Heart-rate range</p>
                    <p className="mt-1 text-lg font-bold text-ink-800">
                      {liveStats.heartRate.min !== null ? `${liveStats.heartRate.min.toFixed(0)}–${liveStats.heartRate.max?.toFixed(0)}` : '—'}
                    </p>
                    <p className="text-xs text-ink-400">
                      Avg {liveStats.heartRate.average !== null ? `${liveStats.heartRate.average.toFixed(1)} BPM` : '—'}
                    </p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent>
                    <p className="stat-label">Temperature range</p>
                    <p className="mt-1 text-lg font-bold text-ink-800">
                      {liveStats.temperature.min !== null ? `${liveStats.temperature.min.toFixed(1)}–${liveStats.temperature.max?.toFixed(1)}°C` : '—'}
                    </p>
                    <p className="text-xs text-ink-400">
                      Avg {liveStats.temperature.average !== null ? `${liveStats.temperature.average.toFixed(2)}°C` : '—'}
                    </p>
                  </CardContent>
                </Card>
              </div>

              {liveReadings.length > 0 ? (
                <div className="h-72">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={liveChartData} margin={{ top: 10, right: 10, bottom: 5, left: -20 }}>
                      <CartesianGrid stroke="#e7e5e4" strokeDasharray="3 3" />
                      <XAxis dataKey="time" tick={{ fill: '#a8a29e', fontSize: 10 }} tickLine={false} minTickGap={28} />
                      <YAxis yAxisId="heart" tick={{ fill: '#a8a29e', fontSize: 10 }} tickLine={false} domain={['auto', 'auto']} />
                      <YAxis yAxisId="temp" orientation="right" tick={{ fill: '#a8a29e', fontSize: 10 }} tickLine={false} domain={['auto', 'auto']} />
                      <Tooltip
                        contentStyle={{ background: '#ffffff', border: '1px solid #e7e5e4', borderRadius: 8, fontSize: 12 }}
                        labelStyle={{ color: '#57534e' }}
                      />
                      <Line yAxisId="heart" type="monotone" dataKey="heartRate" name="Heart rate (BPM)" stroke="#ef4444" strokeWidth={2} dot={false} isAnimationActive={false} />
                      <Line yAxisId="temp" type="monotone" dataKey="temperature" name="Temperature (°C)" stroke="#0d9488" strokeWidth={2} dot={false} isAnimationActive={false} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <div className="flex h-40 items-center justify-center rounded-lg border border-dashed border-ink-200 bg-ink-50 text-sm text-ink-400">
                  Select USB or Bluetooth and connect to begin live readings.
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <CardTitle>Live Data</CardTitle>
                  <p className="mt-1 text-xs text-ink-400">Stream heart rate and temperature directly from the ESP32.</p>
                </div>
                <span className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold ${liveConnected ? 'bg-emerald-50 text-emerald-700' : 'bg-ink-100 text-ink-500'}`}>
                  <span className={`h-2 w-2 rounded-full ${liveConnected ? 'animate-pulse bg-emerald-500' : 'bg-ink-300'}`} />
                  {liveConnected ? 'Connected' : 'Disconnected'}
                </span>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {liveError && <ErrorState message={liveError} />}

              <div className="grid gap-3 sm:grid-cols-[minmax(180px,260px)_auto_auto] sm:items-end">
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium text-ink-700">Connection type</span>
                  <select
                    value={liveSource}
                    disabled={liveConnected || liveBusy}
                    onChange={(event) => setLiveSource(event.target.value as 'usb' | 'bluetooth')}
                    className="h-10 w-full rounded-lg border border-ink-300 bg-white px-3 text-sm text-ink-800 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
                  >
                    <option value="usb">USB / COM port</option>
                    <option value="bluetooth">Bluetooth</option>
                  </select>
                </label>

                {liveConnected ? (
                  <Button variant="outline" onClick={disconnectLiveDevice}>
                    <Unplug className="mr-1.5 h-4 w-4" />
                    Disconnect
                  </Button>
                ) : (
                  <Button onClick={connectLiveDevice} loading={liveBusy}>
                    {liveSource === 'usb' ? <Usb className="mr-1.5 h-4 w-4" /> : <Bluetooth className="mr-1.5 h-4 w-4" />}
                    {liveSource === 'usb' ? 'Choose USB port' : 'Choose Bluetooth device'}
                  </Button>
                )}

                <Button variant="secondary" onClick={downloadLiveData} disabled={liveReadings.length === 0}>
                  <Download className="mr-1.5 h-4 w-4" />
                  Download CSV
                </Button>
              </div>

              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <Card>
                  <CardContent>
                    <p className="stat-label"><HeartPulse className="mr-1 inline h-3.5 w-3.5" />Heart rate</p>
                    <p className="mt-1 text-2xl font-bold text-ink-800">
                      {liveStats.heartRate.latest?.toFixed(0) ?? '—'}
                      {liveStats.heartRate.latest !== null && <span className="ml-1 text-xs font-normal text-ink-400">BPM</span>}
                    </p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent>
                    <p className="stat-label"><Thermometer className="mr-1 inline h-3.5 w-3.5" />Temperature</p>
                    <p className="mt-1 text-2xl font-bold text-ink-800">
                      {liveStats.temperature.latest?.toFixed(2) ?? '—'}
                      {liveStats.temperature.latest !== null && <span className="ml-1 text-xs font-normal text-ink-400">°C</span>}
                    </p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent>
                    <p className="stat-label">Heart-rate range</p>
                    <p className="mt-1 text-lg font-bold text-ink-800">
                      {liveStats.heartRate.min !== null ? `${liveStats.heartRate.min.toFixed(0)}–${liveStats.heartRate.max?.toFixed(0)}` : '—'}
                    </p>
                    <p className="text-xs text-ink-400">
                      Avg {liveStats.heartRate.average !== null ? `${liveStats.heartRate.average.toFixed(1)} BPM` : '—'}
                    </p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent>
                    <p className="stat-label">Temperature range</p>
                    <p className="mt-1 text-lg font-bold text-ink-800">
                      {liveStats.temperature.min !== null ? `${liveStats.temperature.min.toFixed(1)}–${liveStats.temperature.max?.toFixed(1)}°C` : '—'}
                    </p>
                    <p className="text-xs text-ink-400">
                      Avg {liveStats.temperature.average !== null ? `${liveStats.temperature.average.toFixed(2)}°C` : '—'}
                    </p>
                  </CardContent>
                </Card>
              </div>

              {liveReadings.length > 0 ? (
                <div className="h-72">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={liveChartData} margin={{ top: 10, right: 10, bottom: 5, left: -20 }}>
                      <CartesianGrid stroke="#e7e5e4" strokeDasharray="3 3" />
                      <XAxis dataKey="time" tick={{ fill: '#a8a29e', fontSize: 10 }} tickLine={false} minTickGap={28} />
                      <YAxis yAxisId="heart" tick={{ fill: '#a8a29e', fontSize: 10 }} tickLine={false} domain={['auto', 'auto']} />
                      <YAxis yAxisId="temp" orientation="right" tick={{ fill: '#a8a29e', fontSize: 10 }} tickLine={false} domain={['auto', 'auto']} />
                      <Tooltip
                        contentStyle={{ background: '#ffffff', border: '1px solid #e7e5e4', borderRadius: 8, fontSize: 12 }}
                        labelStyle={{ color: '#57534e' }}
                      />
                      <Line yAxisId="heart" type="monotone" dataKey="heartRate" name="Heart rate (BPM)" stroke="#ef4444" strokeWidth={2} dot={false} isAnimationActive={false} />
                      <Line yAxisId="temp" type="monotone" dataKey="temperature" name="Temperature (°C)" stroke="#0d9488" strokeWidth={2} dot={false} isAnimationActive={false} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <div className="flex h-40 items-center justify-center rounded-lg border border-dashed border-ink-200 bg-ink-50 text-sm text-ink-400">
                  Select USB or Bluetooth and connect to begin live readings.
                </div>
              )}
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

interface SerialPortLike { readable?: { getReader(): SerialReaderLike }; open(options: { baudRate: number }): Promise<void>; close(): Promise<void>; }
interface LiveCharacteristicLike {
  startNotifications(): Promise<LiveCharacteristicLike>;
  stopNotifications(): Promise<void>;
  value?: DataView;
  addEventListener(type: 'characteristicvaluechanged', listener: (event: Event) => void): void;
}
interface SerialReaderLike { read(): Promise<{ value?: Uint8Array; done: boolean }>; releaseLock(): Promise<void>; }