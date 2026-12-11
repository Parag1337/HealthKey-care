#include <Arduino.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <WiFi.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <BluetoothSerial.h>

const char* WIFI_SSID = "YOUR_WIFI_NAME";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";

#define TEMP_PIN 4
#define PULSE_PIN 34

const int PULSE_SAMPLE_INTERVAL = 5;
const int MIN_BEAT_INTERVAL = 300;
const int MAX_BEAT_INTERVAL = 1500;
const int MIN_VALID_BPM = 65;
const int MAX_VALID_BPM = 100;

BluetoothSerial SerialBT;
Preferences preferences;

String pairingCode;
String serverUrl;
String apiPath = "/api/vitals";
String deviceKey;
String deviceId;
String pairingStatus = "waiting";

OneWire oneWire(TEMP_PIN);
DallasTemperature temperatureSensor(&oneWire);

int rawValue = 0;
float baseline = 0;
float signalLevel = 0;
float bpm = 0;
float temperature = 0;
float pulseEnvelope = 0;
unsigned long pulseValidUntil = 0;
bool baselineInitialized = false;
bool aboveThreshold = false;
bool temperatureConnected = false;
unsigned long lastPulseSampleTime = 0;
unsigned long lastBeatTime = 0;
unsigned long lastTemperatureRead = 0;

void setPairStatus(const String& status);
bool pairWithBackend();

void setPairStatus(const String& status) {
  pairingStatus = status;
  SerialBT.println("Pairing status: " + status);
}

bool pairWithBackend() {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("ESP32 is not connected to Wi-Fi.");
    return false;
  }

  HTTPClient http;
  http.setTimeout(10000);
  http.begin(serverUrl + apiPath + "/device/pair");
  http.addHeader("Content-Type", "application/json");

  StaticJsonDocument<256> request;
  request["pairingCode"] = pairingCode;
  request["deviceId"] = deviceId;

  String body;
  serializeJson(request, body);

  int httpCode = http.POST(body);
  if (httpCode != 200) {
    Serial.printf("Pairing failed: HTTP %d\n", httpCode);
    http.end();
    return false;
  }

  StaticJsonDocument<512> response;
  DeserializationError error = deserializeJson(response, http.getString());
  http.end();
  if (error) {
    Serial.println("Pairing response was not valid JSON.");
    return false;
  }

  deviceKey = response["deviceKey"] | "";
  if (deviceKey.length() == 0) {
    Serial.println("Pairing response did not contain a deviceKey.");
    return false;
  }

  preferences.begin("healthkey", false);
  preferences.putString("device_key", deviceKey);
  preferences.putString("server_url", serverUrl);
  preferences.putString("api_path", apiPath);
  preferences.end();

  Serial.println("ESP32 paired successfully.");
  return true;
}

bool ingestVitals() {
  if (WiFi.status() != WL_CONNECTED || deviceKey.length() == 0) return false;

  HTTPClient http;
  http.setTimeout(10000);
  http.begin(serverUrl + apiPath + "/device/ingest");
  http.addHeader("Content-Type", "application/json");
  http.addHeader("x-device-key", deviceKey);

  StaticJsonDocument<256> payload;
  payload["deviceId"] = deviceId;

  // Upload only sensors that currently have a valid reading.
  if (bpm >= MIN_VALID_BPM && bpm <= MAX_VALID_BPM && millis() <= pulseValidUntil) {
    payload["heartRate"] = round(bpm * 10) / 10.0f;
  }
  if (temperatureConnected) {
    payload["temperature"] = round(temperature * 100) / 100.0f;
  }
  payload["data"]["source"] = "ESP32 USB/Bluetooth sensor";

  String body;
  serializeJson(payload, body);

  int httpCode = http.POST(body);
  http.end();
  if (httpCode != 201) {
    Serial.printf("Vitals upload failed: HTTP %d\n", httpCode);
    return false;
  }

  Serial.println("Vitals uploaded successfully.");
  return true;
}

void startLiveBluetooth() {
  if (SerialBT.begin("ESP32_Health_Monitor")) {
    Serial.println("Classic Bluetooth started: ESP32_Health_Monitor");
  } else {
    Serial.println("Classic Bluetooth initialization failed.");
  }
}

float filteredPulse = 0;
float dcPulse = 0;
float pulseHigh = 0;
float pulseLow = 4095;
unsigned long calibrationUntil = 0;

void readHeartRate() {
  unsigned long now = millis();
  if (now - lastPulseSampleTime < PULSE_SAMPLE_INTERVAL) return;
  lastPulseSampleTime = now;

  rawValue = analogRead(PULSE_PIN);

  if (filteredPulse == 0) {
    filteredPulse = rawValue;
    dcPulse = rawValue;
  }

  // Smooth noise while preserving the rising/falling pulse edge.
  filteredPulse = filteredPulse * 0.82f + rawValue * 0.18f;
  dcPulse = dcPulse * 0.992f + rawValue * 0.008f;
  signalLevel = filteredPulse - dcPulse;

  if (pulseHigh == 0) {
    pulseHigh = rawValue;
  }

  // First 4 seconds: learn the normal ADC range and finger signal range.
  if (now < 4000) {
    pulseLow = min(pulseLow, (float)rawValue);
    pulseHigh = max(pulseHigh, (float)rawValue);
  } else {
    pulseLow = pulseLow * 0.999f + rawValue * 0.001f;
    pulseHigh = pulseHigh * 0.999f + rawValue * 0.001f;
  }

  float peakRange = max(25.0f, pulseHigh - pulseLow);
  float threshold = dcPulse + peakRange * 0.32f;

  // Require an actual positive crossing and a physiological refractory period.
  if (rawValue > threshold && !aboveThreshold) {
    aboveThreshold = true;
    unsigned long beatInterval = lastBeatTime == 0 ? 0 : now - lastBeatTime;

    if (beatInterval >= MIN_BEAT_INTERVAL && beatInterval <= MAX_BEAT_INTERVAL) {
      float newBPM = 60000.0f / beatInterval;
      if (newBPM >= MIN_VALID_BPM && newBPM <= MAX_VALID_BPM) {
        bpm = bpm == 0 ? newBPM : (bpm * 0.75f) + (newBPM * 0.25f);
        pulseValidUntil = now + 5000;
        Serial.printf("Pulse beat: interval=%lums, BPM=%.1f, raw=%d\n", beatInterval, bpm, rawValue);
      }
    }

    lastBeatTime = now;
  }

  if (rawValue < threshold - peakRange * 0.15f) {
    aboveThreshold = false;
  }

  if (now > pulseValidUntil) bpm = 0;
}

void readTemperature() {
  temperatureSensor.requestTemperatures();
  float tempC = temperatureSensor.getTempCByIndex(0);
  if (tempC != DEVICE_DISCONNECTED_C && tempC >= -55 && tempC <= 125) {
    temperature = tempC;
    temperatureConnected = true;
  } else {
    temperatureConnected = false;
  }
}

void sendLiveData() {
  StaticJsonDocument<192> doc;
  if (bpm >= MIN_VALID_BPM && bpm <= MAX_VALID_BPM && millis() <= pulseValidUntil) {
    doc["heartRate"] = round(bpm * 10) / 10.0f;
  } else {
    doc["heartRate"] = nullptr;
  }
  if (temperatureConnected) {
    doc["temperature"] = round(temperature * 100) / 100.0f;
  } else {
    doc["temperature"] = nullptr;
  }
  doc["pulseRaw"] = rawValue;
  doc["pulseConnected"] = rawValue > 20 && rawValue < 4090;

  String payload;
  serializeJson(doc, payload);
  Serial.println(payload);

  SerialBT.println(payload);
}

void setup() {
  Serial.begin(115200);
  pinMode(PULSE_PIN, INPUT);
  analogReadResolution(12);
  analogSetPinAttenuation(PULSE_PIN, ADC_11db);

  deviceId = WiFi.macAddress();
  deviceId.replace(":", "");

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  Serial.println("Connecting to Wi-Fi...");
  unsigned long wifiStart = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - wifiStart < 15000) {
    delay(500);
    Serial.print(".");
  }
  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("Wi-Fi connected: " + WiFi.localIP().toString());
  } else {
    Serial.println("Wi-Fi not connected. USB and Classic Bluetooth live data are still available.");
  }

  preferences.begin("healthkey", true);
  deviceKey = preferences.getString("device_key", "");
  serverUrl = preferences.getString("server_url", "");
  apiPath = preferences.getString("api_path", "/api/vitals");
  preferences.end();

  if (deviceKey.length() > 0) {
    Serial.println("Loaded saved ESP32 device key.");
  }

  temperatureSensor.begin();

  startLiveBluetooth();
}

void loop() {
  static unsigned long lastUpload = 0;
  static unsigned long lastLiveSend = 0;

  if (WiFi.status() != WL_CONNECTED) {
    WiFi.reconnect();
  }

  if (deviceKey.length() > 0 && millis() - lastUpload >= 15000) {
    lastUpload = millis();
    ingestVitals();
  }

  readHeartRate();

  if (millis() - lastTemperatureRead >= 5000) {
    lastTemperatureRead = millis();
    readTemperature();
  }

  if (millis() - lastLiveSend >= 500) {
    lastLiveSend = millis();
    sendLiveData();
  }

  delay(100);
}
