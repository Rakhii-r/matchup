/* Dedicated booking-access controller. The scoring-effects ESP32 stays separate.
 * ESP32 Arduino core, ArduinoJson 7 and Keypad. Fill in deployment values locally.
 * Outputs are low-voltage control requests to the installed access/lighting
 * system. Free exit and emergency lighting operate independently of this board.
 */
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <Keypad.h>
#include <Preferences.h>
#include <esp_timer.h>
#include <time.h>

const char *SSID = "YOUR_WIFI", *PASSWORD = "YOUR_WIFI_PASSWORD";
const char *ENDPOINT = "https://YOUR_PROJECT.supabase.co/functions/v1/court-controller";
const char *DEVICE_TOKEN = "PROVISION_IN_ADMIN_VENUES";
const char *ROOT_CA = R"PEM(PASTE_DEPLOYMENT_CA_CERTIFICATE_HERE)PEM";
const int RELEASE = 25, PLAY_LIGHTS = 26, LATCH_SENSOR = 27, LIGHT_FEEDBACK = 32;
byte rows[] = {13,14,16,17}, cols[] = {18,19,21};
char keys[4][3] = {{'1','2','3'},{'4','5','6'},{'7','8','9'},{'*','0','#'}};
Keypad keypad(makeKeymap(keys),rows,cols,4,3);
Preferences journal;

struct Command { int64_t seq, deadline, ends; char action[10]; };
enum Outcome : uint8_t { FAILED, APPLIED, ENTRY_LIGHT_FAULT };
struct Ack { int64_t seq; Outcome result; };
struct Pin { char digits[7]; };
QueueHandle_t commands, acknowledgements, pins;
bool latched() { return digitalRead(LATCH_SENSOR) == LOW; }
bool lightsOn() { return digitalRead(LIGHT_FEEDBACK) == LOW; }
int64_t monotonicMs() { return esp_timer_get_time() / 1000; }

// Network I/O runs independently so TLS, a lost network or a stalled response
// cannot stretch the door release pulse or keep playing lights on past expiry.
void networkTask(void*) {
  Ack pending = {}; Pin pin = {};
  for (;;) {
    vTaskDelay(pdMS_TO_TICKS(1000));
    if (WiFi.status() != WL_CONNECTED || time(nullptr) < 1700000000) continue;
    if (!pending.seq) xQueueReceive(acknowledgements,&pending,0);
    xQueueReceive(pins,&pin,0);
    WiFiClientSecure tls;
    tls.setCACert(ROOT_CA);
    HTTPClient http;
    if (!http.begin(tls,ENDPOINT)) continue;
    http.setTimeout(3000);
    http.addHeader("Content-Type","application/json");
    http.addHeader("x-court-token",DEVICE_TOKEN);
    JsonDocument request;
    request["locked"] = latched();
    request["lit"] = lightsOn();
    if (pending.seq) { request["ack"] = pending.seq; request["result"] = pending.result == APPLIED ? "ok" : pending.result == ENTRY_LIGHT_FAULT ? "lights_failed" : "failed"; }
    if (pin.digits[0]) request["pin"] = pin.digits;
    String payload; serializeJson(request,payload);
    // A PIN is submitted once. A disconnected customer may enter it again.
    pin = {};
    if (http.POST(payload) == 200) {
      JsonDocument reply;
      if (!deserializeJson(reply,http.getString())) {
        pending = {};
        if (!reply["seq"].isNull()) {
          Command cmd = {};
          cmd.seq=reply["seq"].as<int64_t>();
          cmd.ends=reply["until"].as<int64_t>();
          cmd.deadline=reply["deadline"].as<int64_t>();
          strlcpy(cmd.action,reply["action"] | "",sizeof(cmd.action));
          xQueueOverwrite(commands,&cmd);
        }
      }
    }
    http.end();
  }
}

Command running = {};
int64_t lastSeq=0, releaseUntil=0, lightsUntil=0;
Outcome lastResult=FAILED;
bool checkingLight=false, doorOpened=false, wantedLight=false;
int64_t feedbackDeadline=0;
void acknowledge(int64_t seq,Outcome result) {
  lastResult=result;
  if (result!=FAILED) {
    journal.putUChar("outcome",result);
    journal.putLong64("applied",seq);
  }
  Ack ack={seq,result}; xQueueOverwrite(acknowledgements,&ack);
}
void requestLight(bool on, int64_t ends) {
  wantedLight=on;
  digitalWrite(PLAY_LIGHTS,on?HIGH:LOW);
  const int64_t remaining=ends-int64_t(time(nullptr));
  lightsUntil=on ? monotonicMs()+max(int64_t(0),remaining)*1000 : 0;
  checkingLight=true;
  feedbackDeadline=monotonicMs()+1000;
}
void apply(Command cmd) {
  const time_t now=time(nullptr);
  if (cmd.seq < lastSeq || now >= cmd.deadline || now >= cmd.ends || now < 1700000000) return;
  if (cmd.seq == lastSeq) {
    if (!running.seq) { Ack ack={lastSeq,lastResult}; xQueueOverwrite(acknowledgements,&ack); }
    return;
  }
  if (running.seq) {digitalWrite(RELEASE,LOW); running={};}
  checkingLight=false; doorOpened=false;
  // Journal before acting. An interrupted release is never replayed after reboot.
  if (journal.putLong64("seq",cmd.seq) != sizeof(int64_t)) return;
  lastSeq=cmd.seq; lastResult=FAILED;
  if (!strcmp(cmd.action,"unlock")) {
    running=cmd;
    releaseUntil=monotonicMs()+min(int64_t(3000),int64_t(cmd.ends-now)*1000);
    digitalWrite(RELEASE,HIGH);
  } else if (!strcmp(cmd.action,"on") || !strcmp(cmd.action,"off")) {
    running=cmd;
    requestLight(!strcmp(cmd.action,"on"),cmd.ends);
  }
}

void setup() {
  pinMode(RELEASE,OUTPUT); digitalWrite(RELEASE,LOW);
  pinMode(PLAY_LIGHTS,OUTPUT); digitalWrite(PLAY_LIGHTS,LOW);
  pinMode(LATCH_SENSOR,INPUT_PULLUP); pinMode(LIGHT_FEEDBACK,INPUT_PULLUP);
  journal.begin("court-access",false);
  lastSeq=journal.getLong64("seq",0);
  if (journal.getLong64("applied",-1)==lastSeq) lastResult=static_cast<Outcome>(journal.getUChar("outcome",FAILED));
  commands=xQueueCreate(1,sizeof(Command)); acknowledgements=xQueueCreate(1,sizeof(Ack)); pins=xQueueCreate(1,sizeof(Pin));
  if (lastSeq) { Ack ack={lastSeq,lastResult}; xQueueOverwrite(acknowledgements,&ack); }
  WiFi.mode(WIFI_STA); WiFi.setAutoReconnect(true); WiFi.begin(SSID,PASSWORD);
  configTime(0,0,"pool.ntp.org","time.google.com");
  xTaskCreate(networkTask,"court-network",12288,nullptr,1,nullptr);
}

void loop() {
  static Pin entry={};
  static int64_t lastKey=0;
  int64_t now=monotonicMs();
  if (lightsUntil && now>=lightsUntil) { digitalWrite(PLAY_LIGHTS,LOW); lightsUntil=0; }
  if (running.seq && checkingLight) {
    if (lightsOn()==wantedLight || now>=feedbackDeadline) {
      Outcome result=lightsOn()==wantedLight ? APPLIED : doorOpened ? ENTRY_LIGHT_FAULT : FAILED;
      acknowledge(running.seq,result);
      running={}; checkingLight=false;
    }
  } else if (running.seq) {
    if (!latched() && now<releaseUntil && time(nullptr)<running.ends) {
      digitalWrite(RELEASE,LOW);
      doorOpened=true;
      requestLight(true,running.ends);
    } else if (now>=releaseUntil) {
      digitalWrite(RELEASE,LOW);
      acknowledge(running.seq,FAILED);
      running={};
    }
  }
  Command cmd;
  if (xQueueReceive(commands,&cmd,0)) apply(cmd);
  char key=keypad.getKey();
  if (now-lastKey>15000) entry={};
  if (key) {
    lastKey=now;
    if (key=='*') entry={};
    else if (key=='#') {
      if (strlen(entry.digits)==6 && WiFi.status()==WL_CONNECTED) xQueueOverwrite(pins,&entry);
      entry={};
    } else if (strlen(entry.digits)<6) entry.digits[strlen(entry.digits)]=key;
  }
  delay(5);
}

