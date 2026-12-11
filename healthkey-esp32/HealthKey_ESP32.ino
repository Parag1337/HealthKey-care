#include <Arduino.h>
#include <ArduinoJson.h>
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <WiFi.h>

const char* WIFI_SSID = "YOUR_WIFI_NAME";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";

#define BLE_SERVICE_UUID        "4fafc201-1fb5-459e-8fcc-c5c9c331914b"
#define BLE_PAIR_CONFIG_UUID    "beb5483e-36e1-4688-b7f5-ea07361b26a8"
#define BLE_PAIR_STATUS_UUID    "1fd7ad3f-5c1d-4b8d-a8df-c4de2710ed9a"

BLECharacteristic* pairConfigCharacteristic;
BLECharacteristic* pairStatusCharacteristic;
BLEServer* bleServer;
Preferences preferences;

String pairingCode;
String serverUrl;
String apiPath = "/api/vitals";
String deviceKey;
String deviceId;
String pairingStatus = "waiting";

class PairConfigCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* characteristic) override {
    String payload = characteristic->getValue();
    if (payload.length() == 0) return;

    StaticJsonDocument<512> doc;
    DeserializationError error = deserializeJson(doc, payload);
    if (error) {
      setPairStatus("invalid-json");
      return;
    }

    pairingCode = doc["pairingCode"] | "";
    serverUrl = doc["serverUrl"] | "";
    apiPath = doc["apiPath"] | "/api/vitals";

    if (pairingCode.length() != 6 || serverUrl.length() == 0) {
      setPairStatus("invalid-payload");
      return;
    }

    setPairStatus("pairing");
    if (pairWithBackend()) {
      setPairStatus("paired");
    } else {
      setPairStatus("pairing-failed");
    }
  }
};

class ServerCallbacks : public BLEServerCallbacks {
  void onDisconnect(BLEServer* server) override {
    BLEAdvertising* advertising = server->getAdvertising();
    advertising->start();
  }
};

void setPairStatus(const String& status) {
  pairingStatus = status;
  if (pairStatusCharacteristic) {
    pairStatusCharacteristic->setValue(status);
    pairStatusCharacteristic->notify();
  }
  Serial.println("Pairing status: " + status);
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

  // Replace these placeholder values with actual sensor readings.
  // Only add fields for sensors that are currently available.
  payload["heartRate"] = 78;
  payload["spo2"] = 98;
  payload["temperature"] = 36.7;
  payload["data"]["source"] = "ESP32";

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

void startBleProvisioning() {
  BLEDevice::init("HealthKey-" + deviceId);
  bleServer = BLEDevice::createServer();
  bleServer->setCallbacks(new ServerCallbacks());

  BLEService* service = bleServer->createService(BLE_SERVICE_UUID);

  pairConfigCharacteristic = service->createCharacteristic(
    BLE_PAIR_CONFIG_UUID,
    BLECharacteristic::PROPERTY_WRITE
  );
  pairConfigCharacteristic->setCallbacks(new PairConfigCallbacks());

  pairStatusCharacteristic = service->createCharacteristic(
    BLE_PAIR_STATUS_UUID,
    BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY
  );
  pairStatusCharacteristic->addDescriptor(new BLE2902());
  pairStatusCharacteristic->setValue("waiting");

  service->start();

  BLEAdvertising* advertising = BLEDevice::getAdvertising();
  advertising->addServiceUUID(BLE_SERVICE_UUID);
  advertising->setScanResponse(true);
  advertising->setMinPreferred(0x06);
  advertising->setMinPreferred(0x12);
  advertising->start();

  Serial.println("BLE provisioning active.");
}

void setup() {
  Serial.begin(115200);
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
    Serial.println("Wi-Fi not connected. BLE provisioning can still configure the pairing code.");
  }

  preferences.begin("healthkey", true);
  deviceKey = preferences.getString("device_key", "");
  serverUrl = preferences.getString("server_url", "");
  apiPath = preferences.getString("api_path", "/api/vitals");
  preferences.end();

  if (deviceKey.length() > 0) {
    Serial.println("Loaded saved ESP32 device key.");
  }

  startBleProvisioning();
}

void loop() {
  static unsigned long lastUpload = 0;

  if (WiFi.status() != WL_CONNECTED) {
    WiFi.reconnect();
  }

  if (deviceKey.length() > 0 && millis() - lastUpload >= 15000) {
    lastUpload = millis();
    ingestVitals();
  }

  delay(100);
}
