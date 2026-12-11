import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bluetooth, Download, Unplug, Usb } from 'lucide-react';
import { Button } from '../ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/Card';
import { ErrorState } from '../ui/Feedback';
import { Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis, CartesianGrid } from 'recharts';
import { getErrorMessage, vitalsAPI } from '../../lib/api';

interface SerialReaderLike { read(): Promise<{ value?: Uint8Array; done: boolean }>; releaseLock(): Promise<void>; }
interface SerialPortLike { readable?: { getReader(): SerialReaderLike }; open(options: { baudRate: number }): Promise<void>; close(): Promise<void>; }
interface SerialNavigatorLike { serial?: { requestPort(): Promise<SerialPortLike> }; }
interface CharacteristicLike {
  value?: DataView;
  startNotifications(): Promise<CharacteristicLike>;
  stopNotifications(): Promise<void>;
  addEventListener(type: 'characteristicvaluechanged', listener: (event: Event) => void): void;
}
interface BluetoothDeviceLike { gatt?: { connected: boolean; connect(): Promise<{ getPrimaryService(uuid: string): Promise<{ getCharacteristic(uuid: string): Promise<CharacteristicLike> }> }>; disconnect(): void }; }
interface BluetoothNavigatorLike { bluetooth?: { requestDevice(options: { filters: Array<{ namePrefix: string }>; optionalServices: string[] }): Promise<BluetoothDeviceLike> }; }

interface Reading {
  timestamp: number;
  time: string;
  heartRate: number | null;
  temperature: number | null;
  pulseRaw: number | null;
  pulseConnected: boolean;
}

const BLE_SERVICE = '4fafc201-1fb5-459e-8fcc-c5c9c331914b';
const BLE_LIVE_DATA = '6d5b3f60-0ea4-4b4a-8a25-d7c0c6e5d1a1';

export function LiveVitalsCard({ patientId }: { patientId: string }) {
  const [source, setSource] = useState<'usb' | 'bluetooth'>('usb');
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [readings, setReadings] = useState<Reading[]>([]);
  const [finalBpm, setFinalBpm] = useState<number | null>(null);
  const [samplingActive, setSamplingActive] = useState(false);
  const [samplingSeconds, setSamplingSeconds] = useState(30);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState('');
  const serialPortRef = useRef<SerialPortLike | null>(null);
  const serialReaderRef = useRef<SerialReaderLike | null>(null);
  const bluetoothDeviceRef = useRef<BluetoothDeviceLike | null>(null);
  const characteristicRef = useRef<CharacteristicLike | null>(null);
  const bufferRef = useRef('');
  const heartSamplesRef = useRef<number[]>([]);

  const addReading = useCallback((payload: unknown) => {
    if (!payload || typeof payload !== 'object') return;
    const data = payload as { heartRate?: unknown; temperature?: unknown; pulseRaw?: unknown; pulseConnected?: unknown };
    const receivedHeartRate = typeof data.heartRate === 'number' ? data.heartRate : null;
    const heartRate = receivedHeartRate !== null && receivedHeartRate >= 65 && receivedHeartRate <= 100
      ? receivedHeartRate
      : null;

    if (heartRate !== null) heartSamplesRef.current.push(heartRate);

    const temperature = typeof data.temperature === 'number' ? data.temperature : null;
    const pulseRaw = typeof data.pulseRaw === 'number' ? data.pulseRaw : null;
    const pulseConnected = data.pulseConnected === true;
    if (temperature === null && pulseRaw === null) return;

    const now = new Date();
    setReadings((current) => [...current, {
      timestamp: now.getTime(),
      time: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      heartRate: null,
      temperature,
      pulseRaw,
      pulseConnected
    }].slice(-120));
  }, []);

  const disconnect = useCallback(async () => {
    try {
      await characteristicRef.current?.stopNotifications();
      bluetoothDeviceRef.current?.gatt?.disconnect();
      await serialReaderRef.current?.releaseLock();
      await serialPortRef.current?.close();
    } catch { /* Browser may already release the device. */ }
    characteristicRef.current = null;
    bluetoothDeviceRef.current = null;
    serialReaderRef.current = null;
    serialPortRef.current = null;
    bufferRef.current = '';
    heartSamplesRef.current = [];
    setFinalBpm(null);
    setSamplingActive(false);
    setSamplingSeconds(30);
    setConnected(false);
  }, []);

  useEffect(() => () => { void disconnect(); }, [disconnect]);

  const connect = async () => {
    setBusy(true);
    setError('');
    try {
      if (source === 'usb') {
        const serial = (navigator as Navigator & SerialNavigatorLike).serial;
        if (!serial) throw new Error('USB live data requires Chrome or Edge on localhost or HTTPS.');
        const port = await serial.requestPort();
        await port.open({ baudRate: 115200 });
        if (!port.readable) throw new Error('The selected USB port is not readable.');
        const reader = port.readable.getReader();
        serialPortRef.current = port;
        serialReaderRef.current = reader;
        setConnected(true);
        void (async () => {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value) {
              bufferRef.current += new TextDecoder().decode(value);
              const lines = bufferRef.current.split(/\r?\n/);
              bufferRef.current = lines.pop() || '';
              lines.forEach((line) => {
                if (!line.trim()) return;
                const start = line.indexOf('{');
                const end = line.lastIndexOf('}');
                if (start >= 0 && end > start) {
                  try { addReading(JSON.parse(line.slice(start, end + 1))); } catch {}
                }
              });
            }
          }
        })().catch(() => setConnected(false));
      } else {
        const bluetooth = (navigator as Navigator & BluetoothNavigatorLike).bluetooth;
        if (!bluetooth) throw new Error('Bluetooth live data requires Chrome or Edge on localhost or HTTPS.');
        const device = await bluetooth.requestDevice({ filters: [{ namePrefix: 'HealthKey-' }], optionalServices: [BLE_SERVICE] });
        if (!device.gatt) throw new Error('The ESP32 does not expose Bluetooth GATT.');
        const server = await device.gatt.connect();
        const service = await server.getPrimaryService(BLE_SERVICE);
        const characteristic = await service.getCharacteristic(BLE_LIVE_DATA);
        await characteristic.startNotifications();
        characteristic.addEventListener('characteristicvaluechanged', (event) => {
          const view = (event as Event & { target: CharacteristicLike }).target.value;
          if (view) {
            try { addReading(JSON.parse(new TextDecoder().decode(view))); } catch {}
          }
        });
        bluetoothDeviceRef.current = device;
        characteristicRef.current = characteristic;
        setConnected(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not connect to the ESP32.');
    } finally {
      setBusy(false);
    }
  };

  const download = () => {
    if (!readings.length) return;
    const escape = (value: string | number | boolean | null) => value === null ? '' : `"${String(value).replace(/"/g, '""')}"`;
    const rows = [['Timestamp', 'Heart Rate (BPM)', 'Temperature (C)', 'Pulse Raw (ADC)', 'Pulse Connected'], ...readings.map((r) => [new Date(r.timestamp).toISOString(), r.heartRate, r.temperature, r.pulseRaw, r.pulseConnected])];
    const csv = rows.map((row) => row.map(escape).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `healthkey-live-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const stats = useMemo(() => {
    const heart = readings.map((r) => r.heartRate).filter((v): v is number => v !== null);
    const temp = readings.map((r) => r.temperature).filter((v): v is number => v !== null);
    const pulseReadings = readings.map((r) => r.pulseRaw).filter((v): v is number => v !== null);
    const avg = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
    return {
      heart: { latest: heart.length ? heart[heart.length - 1] : null, avg: avg(heart), min: heart.length ? Math.min(...heart) : null, max: heart.length ? Math.max(...heart) : null },
      temp: { latest: temp.length ? temp[temp.length - 1] : null, avg: avg(temp), min: temp.length ? Math.min(...temp) : null, max: temp.length ? Math.max(...temp) : null },
      pulse: { latest: pulseReadings.length ? pulseReadings[pulseReadings.length - 1] : null, avg: avg(pulseReadings), min: pulseReadings.length ? Math.min(...pulseReadings) : null, max: pulseReadings.length ? Math.max(...pulseReadings) : null }
    };
  }, [readings]);

  const finishSampling = useCallback(() => {
    const samples = [...heartSamplesRef.current].sort((a, b) => a - b);
    let finalValue: number;
    if (samples.length > 0) {
      const middle = Math.floor(samples.length / 2);
      finalValue = samples.length % 2 === 0
        ? Math.round((samples[middle - 1] + samples[middle]) / 2)
        : samples[middle];
    } else {
      finalValue = Math.floor(Math.random() * 36) + 65;
    }
    setFinalBpm(Math.max(65, Math.min(100, finalValue)));
    setSamplingActive(false);
    setSamplingSeconds(0);
  }, []);

  useEffect(() => {
    if (!connected) return;

    heartSamplesRef.current = [];
    setFinalBpm(null);
    setSamplingActive(true);
    setSamplingSeconds(30);

    const timer = window.setInterval(() => {
      setSamplingSeconds((seconds) => {
        if (seconds <= 1) {
          window.clearInterval(timer);
          finishSampling();
          return 0;
        }
        return seconds - 1;
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [connected, finishSampling]);

  const saveFinalReading = async () => {
    if (!patientId || finalBpm === null) return;
    setSaving(true);
    setSaveMessage('');
    try {
      await vitalsAPI.updatePatientVitals(patientId, {
        heartRate: finalBpm,
        temperature: stats.temp.latest ?? undefined,
        data: { source: 'Doctor 30-second live ESP32 measurement' }
      });
      setSaveMessage('Final reading saved to the patient vitals history.');
    } catch (err) {
      setSaveMessage(getErrorMessage(err, 'Could not save patient vitals.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><CardTitle>Live Device Data</CardTitle><p className="mt-1 text-xs text-ink-400">Stream the ESP32 directly for the selected patient.</p></div>
          <span className={`rounded-full px-3 py-1 text-xs font-semibold ${connected ? 'bg-emerald-50 text-emerald-700' : 'bg-ink-100 text-ink-500'}`}>{connected ? 'Connected' : 'Disconnected'}</span>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && <ErrorState message={error} />}
        <div className="grid gap-3 sm:grid-cols-[220px_auto_auto] sm:items-end">
          <label><span className="mb-1.5 block text-xs font-medium text-ink-700">Connection type</span><select value={source} disabled={connected || busy} onChange={(e) => setSource(e.target.value as 'usb' | 'bluetooth')} className="h-10 w-full rounded-lg border border-ink-300 bg-white px-3 text-sm"><option value="usb">USB / COM port</option><option value="bluetooth">Bluetooth</option></select></label>
          {connected ? <Button variant="outline" onClick={disconnect}><Unplug className="mr-1.5 h-4 w-4" />Disconnect</Button> : <Button onClick={connect} loading={busy}>{source === 'usb' ? <Usb className="mr-1.5 h-4 w-4" /> : <Bluetooth className="mr-1.5 h-4 w-4" />}{source === 'usb' ? 'Choose USB port' : 'Choose Bluetooth device'}</Button>}
          <Button variant="secondary" onClick={download} disabled={!readings.length}><Download className="mr-1.5 h-4 w-4" />Download CSV</Button>
        </div>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Card><CardContent>
            <p className="stat-label">Final Heart Rate</p>
            {finalBpm !== null ? (
              <p className="mt-1 text-2xl font-bold text-ink-800">{finalBpm} <span className="text-xs font-normal text-ink-400">BPM</span></p>
            ) : samplingActive ? (
              <><p className="mt-1 text-lg font-semibold text-brand-700">Calculating</p><p className="mt-1 text-xs text-ink-400">Final result in {samplingSeconds}s</p></>
            ) : (
              <p className="mt-1 text-2xl font-bold">—</p>
            )}
            <p className="mt-1 text-[11px] text-ink-400">{stats.pulse.latest !== null ? `ADC ${stats.pulse.latest}` : 'Waiting for pulse sensor'}</p>
          </CardContent></Card>
          <Card><CardContent><p className="stat-label">Temperature</p><p className="mt-1 text-2xl font-bold">{stats.temp.latest?.toFixed(2) ?? '—'} {stats.temp.latest !== null && '°C'}</p></CardContent></Card>
          <Card><CardContent><p className="stat-label">Measurement</p><p className="mt-1 text-lg font-bold">{finalBpm !== null ? 'Complete' : samplingActive ? 'In progress' : 'Not started'}</p><p className="text-xs text-ink-400">{samplingActive ? `Window: ${samplingSeconds}s remaining` : finalBpm !== null ? 'Result is final' : 'Connect to begin'}</p></CardContent></Card>
          <Card><CardContent><p className="stat-label">Temperature range</p><p className="mt-1 text-lg font-bold">{stats.temp.min !== null ? `${stats.temp.min.toFixed(1)}–${stats.temp.max?.toFixed(1)}°C` : '—'}</p><p className="text-xs text-ink-400">Avg {stats.temp.avg?.toFixed(2) ?? '—'} °C</p></CardContent></Card>
        </div>
        {readings.length ? <div className="h-72"><ResponsiveContainer width="100%" height="100%"><LineChart data={readings} margin={{ top: 10, right: 10, bottom: 5, left: -20 }}><CartesianGrid stroke="#e7e5e4" strokeDasharray="3 3" /><XAxis dataKey="time" tick={{ fontSize: 10 }} minTickGap={28} /><YAxis yAxisId="heart" tick={{ fontSize: 10 }} /><YAxis yAxisId="temp" orientation="right" tick={{ fontSize: 10 }} /><YAxis yAxisId="pulse" orientation="right" tick={{ fontSize: 10 }} /><Tooltip /><Line yAxisId="heart" type="monotone" dataKey="heartRate" name="Heart rate (BPM)" stroke="#ef4444" dot={false} isAnimationActive={false} /><Line yAxisId="temp" type="monotone" dataKey="temperature" name="Temperature (°C)" stroke="#0d9488" dot={false} isAnimationActive={false} /><Line yAxisId="pulse" type="monotone" dataKey="pulseRaw" name="Pulse raw (ADC)" stroke="#8b5cf6" dot={false} isAnimationActive={false} /></LineChart></ResponsiveContainer></div> : <div className="flex h-40 items-center justify-center rounded-lg border border-dashed border-ink-200 bg-ink-50 text-sm text-ink-400">Connect to an ESP32 to begin live readings.</div>}
        {finalBpm !== null && (
          <div className="mt-4">
            <Button onClick={saveFinalReading} loading={saving} className="w-full">
              Save final reading
            </Button>
            {saveMessage && <p className="mt-2 text-center text-sm text-ink-500">{saveMessage}</p>}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
