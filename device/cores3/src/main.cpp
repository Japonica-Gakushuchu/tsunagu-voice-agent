#include <Arduino.h>
#include <M5Unified.h>
#include <WiFi.h>
#include <WebSocketsClient.h>
#include "secrets.h"

SafeWebSocketsDebugPortClass webSocketsDebugPort;

namespace {
#ifndef TSUNAGU_DEMO_MODE
#define TSUNAGU_DEMO_MODE 0
#endif

constexpr bool DEMO_MODE = TSUNAGU_DEMO_MODE != 0;
constexpr uint32_t INPUT_RATE = 16000, OUTPUT_RATE = 24000;
constexpr size_t FRAME_SAMPLES = 320;
constexpr size_t MAX_REPLY_BYTES = OUTPUT_RATE * sizeof(int16_t) * 20;
constexpr size_t DEMO_MAX_RECORD_BYTES = INPUT_RATE * sizeof(int16_t) * 10;
constexpr uint32_t DEMO_CONNECTING_MS = 700;
constexpr uint32_t DEMO_THINKING_MS = 1500;
constexpr uint32_t DEMO_TRANSCRIPT_MS = 500;
constexpr uint32_t MIC_LEVEL_INTERVAL_MS = 250;
constexpr uint32_t WIFI_CONNECTION_TIMEOUT_MS = 10000;
constexpr uint32_t WIFI_SWITCH_DELAY_MS = 250;
constexpr const char* DEMO_TRANSCRIPT = "今日は散歩に行ってきました";
constexpr int START_X=35, START_Y=145, START_W=250, START_H=64;
constexpr int BACK_X=8, BACK_Y=6, BACK_W=96, BACK_H=42;
constexpr int REC_X=160, REC_Y=164, REC_R=48;
constexpr int LEVEL_X=104, LEVEL_Y=218, LEVEL_W=112, LEVEL_H=10;

enum class Screen { HOME, TALK };
enum class State { OFF, CONNECTING, LISTENING, RECORDING, THINKING, SPEAKING, ERROR };
Screen screen = Screen::HOME;
State state = State::OFF;
WebSocketsClient ws;
int16_t micFrame[FRAME_SAMPLES];
int16_t* replyAudio = nullptr;
size_t replyBytes = 0;
bool replyEnded = false;
bool playbackActive = false;
uint32_t demoConnectingAt = 0;
uint32_t demoThinkingAt = 0;
uint32_t lastMicLevelAt = 0;
bool demoTranscriptShown = false;
String userTranscript;
String assistantTranscript;
uint32_t currentMicLevel = 0;

bool inRect(int x,int y,int bx,int by,int bw,int bh){return x>=bx&&x<=bx+bw&&y>=by&&y<=by+bh;}
bool inCircle(int x,int y,int cx,int cy,int r){int dx=x-cx,dy=y-cy;return dx*dx+dy*dy<=r*r;}

const char* title(){
  switch(state){case State::CONNECTING:return "CONNECTING";case State::LISTENING:return "LISTENING";
    case State::RECORDING:return "RECORDING";case State::THINKING:return "THINKING";
    case State::SPEAKING:return "SPEAKING";case State::ERROR:return "ERROR";default:return "OFF";}
}
void drawHome(){
  M5.Display.fillScreen(TFT_WHITE);
  M5.Display.setFont(&fonts::lgfxJapanGothic_12);M5.Display.setTextColor(TFT_NAVY);M5.Display.setTextSize(3);
  M5.Display.setTextDatum(textdatum_t::middle_center);M5.Display.drawString("つなぐ",160,58);
  M5.Display.setTextColor(TFT_DARKGREY);M5.Display.setTextSize(1);M5.Display.drawString("会話をはじめましょう",160,104);
  M5.Display.fillRoundRect(START_X,START_Y,START_W,START_H,18,TFT_BLUE);
  M5.Display.setTextColor(TFT_WHITE);M5.Display.setTextSize(2);M5.Display.drawString("会話をはじめる",160,177);
  M5.Display.setTextDatum(textdatum_t::top_left);M5.Display.setFont(&fonts::Font0);
}
void drawMicSymbol(int x,int y,uint32_t color){
  M5.Display.drawRoundRect(x-10,y-20,20,31,9,color);M5.Display.drawLine(x-17,y,x-17,y+4,color);
  M5.Display.drawLine(x+17,y,x+17,y+4,color);M5.Display.drawArc(x,y+3,17,16,0,180,color);
  M5.Display.drawLine(x,y+19,x,y+25,color);M5.Display.drawLine(x-9,y+25,x+9,y+25,color);
}
void drawLevelMeter(uint32_t level){
  M5.Display.fillRect(LEVEL_X-2,LEVEL_Y-2,LEVEL_W+4,LEVEL_H+4,TFT_WHITE);
  const uint32_t thresholds[5]={100,250,500,1000,2000};
  for(int i=0;i<5;++i){const int x=LEVEL_X+i*23;const uint32_t color=level>=thresholds[i]?(i<3?TFT_GREEN:TFT_ORANGE):TFT_LIGHTGREY;M5.Display.fillRoundRect(x,LEVEL_Y,19,LEVEL_H,3,color);}
}
void drawTranscriptCard(){
  if(userTranscript.length()==0)return;
  M5.Display.fillRoundRect(12,130,296,96,12,0xEF7D);M5.Display.drawRoundRect(12,130,296,96,12,TFT_LIGHTGREY);
  M5.Display.setFont(&fonts::lgfxJapanGothic_12);M5.Display.setTextColor(TFT_DARKGREY);M5.Display.setTextSize(1);
  M5.Display.setCursor(25,141);M5.Display.print("あなた");
  M5.Display.setTextColor(TFT_BLACK);M5.Display.setTextSize(1);M5.Display.setCursor(25,165);
  M5.Display.setTextWrap(true,true);M5.Display.print(userTranscript);M5.Display.setTextWrap(false,false);
}
void drawAssistantTranscriptCard(){
  if(assistantTranscript.length()==0)return;
  constexpr int CARD_X=12,CARD_Y=52,CARD_W=296,CARD_H=72;
  M5.Display.fillRoundRect(CARD_X,CARD_Y,CARD_W,CARD_H,12,0xEF7D);
  M5.Display.drawRoundRect(CARD_X,CARD_Y,CARD_W,CARD_H,12,TFT_LIGHTGREY);
  M5.Display.setFont(&fonts::lgfxJapanGothic_12);M5.Display.setTextDatum(textdatum_t::top_left);
  M5.Display.setTextColor(TFT_DARKGREY);M5.Display.setTextSize(1);M5.Display.setCursor(22,60);M5.Display.print("AI");
  M5.Display.setTextColor(TFT_BLACK);M5.Display.setCursor(22,79);
  M5.Display.setClipRect(20,77,280,39);M5.Display.setTextWrap(true,false);M5.Display.print(assistantTranscript);
  M5.Display.setTextWrap(false,false);M5.Display.clearClipRect();
}
void drawTalk(){
  M5.Display.fillScreen(TFT_WHITE);M5.Display.fillRoundRect(BACK_X,BACK_Y,BACK_W,BACK_H,10,0xDEFB);
  M5.Display.setFont(&fonts::lgfxJapanGothic_12);M5.Display.setTextDatum(textdatum_t::middle_center);
  M5.Display.setTextColor(TFT_BLACK);M5.Display.setTextSize(2);M5.Display.drawString("終了",BACK_X+BACK_W/2,BACK_Y+BACK_H/2);
  M5.Display.setTextColor(TFT_NAVY);M5.Display.setTextSize(2);M5.Display.drawString("つなぐ",270,27);
  const char* heading="";const char* guide="";
  switch(state){
    case State::CONNECTING:heading="AIにつないでいます";guide="そのままお待ちください";break;
    case State::LISTENING:heading="お話しください";break;
    case State::RECORDING:heading="聞いています";guide="話し終わったら停止を押す";break;
    case State::THINKING:heading="考えています…";guide="操作せずにお待ちください";break;
    case State::SPEAKING:heading="つなぐがお話ししています";guide="そのままお聞きください";break;
    case State::ERROR:heading="接続できませんでした";guide="終了して、もう一度お試しください";break;
    default:break;
  }
  const bool showAssistantTranscript=assistantTranscript.length()>0&&(state==State::SPEAKING||state==State::LISTENING);
  if(showAssistantTranscript)drawAssistantTranscriptCard();
  else{
    M5.Display.setTextColor(TFT_BLACK);M5.Display.setTextSize(2);M5.Display.drawString(heading,160,72);
    M5.Display.setTextColor(TFT_DARKGREY);M5.Display.setTextSize(1);M5.Display.drawString(guide,160,105);
  }
  if(state==State::LISTENING||state==State::RECORDING){
    M5.Display.fillCircle(REC_X,REC_Y,REC_R,state==State::RECORDING?TFT_RED:TFT_BLUE);
    M5.Display.drawCircle(REC_X,REC_Y,REC_R,TFT_DARKGREY);
    if(state==State::LISTENING){
      drawMicSymbol(REC_X,REC_Y-2,TFT_WHITE);
      M5.Display.setTextColor(TFT_DARKGREY);M5.Display.setTextSize(1);M5.Display.drawString("マイクを押して話す",REC_X,228);
    }
    else{M5.Display.fillRoundRect(REC_X-16,REC_Y-16,32,32,5,TFT_WHITE);drawLevelMeter(currentMicLevel);}
  }
  M5.Display.setTextDatum(textdatum_t::top_left);M5.Display.setFont(&fonts::Font0);
}
void setState(State next){state=next;Serial.printf("Device state: %s\n",title());if(screen==Screen::TALK)drawTalk();}
void setError(const char* reason){Serial.printf("Entering ERROR state. reason=%s\n",reason);setState(State::ERROR);}
void sendEvent(const char* json){if(ws.isConnected())ws.sendTXT(json);}

const char* wifiStatusName(wl_status_t status){
  switch(status){
    case WL_IDLE_STATUS:return "IDLE";
    case WL_NO_SSID_AVAIL:return "NO_SSID_AVAIL";
    case WL_SCAN_COMPLETED:return "SCAN_COMPLETED";
    case WL_CONNECTED:return "CONNECTED";
    case WL_CONNECT_FAILED:return "CONNECT_FAILED";
    case WL_CONNECTION_LOST:return "CONNECTION_LOST";
    case WL_DISCONNECTED:return "DISCONNECTED";
    default:return "UNKNOWN";
  }
}

bool connectWiFiNetwork(const char* label,const char* ssid,const char* password){
  Serial.printf("Wi-Fi %s connecting...\n",label);
  WiFi.begin(ssid,password);
  const uint32_t deadline=millis()+WIFI_CONNECTION_TIMEOUT_MS;
  while(WiFi.status()!=WL_CONNECTED&&(int32_t)(deadline-millis())>0){M5.update();delay(50);}
  if(WiFi.status()==WL_CONNECTED){Serial.printf("Wi-Fi %s connected.\n",label);return true;}
  Serial.printf("Wi-Fi %s failed. status=%d (%s)\n",label,static_cast<int>(WiFi.status()),wifiStatusName(WiFi.status()));
  return false;
}

bool connectWiFiWithFallback(){
  WiFi.mode(WIFI_STA);
  if(connectWiFiNetwork("PRIMARY",WIFI_PRIMARY_SSID,WIFI_PRIMARY_PASSWORD))return true;
  WiFi.disconnect(false);
  delay(WIFI_SWITCH_DELAY_MS);
  return connectWiFiNetwork("BACKUP",WIFI_BACKUP_SSID,WIFI_BACKUP_PASSWORD);
}

int hexValue(char value){
  if(value>='0'&&value<='9')return value-'0';
  if(value>='a'&&value<='f')return value-'a'+10;
  if(value>='A'&&value<='F')return value-'A'+10;
  return -1;
}
void appendUtf8(String& output,uint32_t codepoint){
  if(codepoint<=0x7F){output+=(char)codepoint;}
  else if(codepoint<=0x7FF){output+=(char)(0xC0|(codepoint>>6));output+=(char)(0x80|(codepoint&0x3F));}
  else{output+=(char)(0xE0|(codepoint>>12));output+=(char)(0x80|((codepoint>>6)&0x3F));output+=(char)(0x80|(codepoint&0x3F));}
}
String jsonStringField(const char* json,const char* field){
  String marker=String("\"")+field+"\":\"";const char* cursor=strstr(json,marker.c_str());if(!cursor)return String();
  cursor+=marker.length();String output;output.reserve(160);
  while(*cursor&&*cursor!='\"'){
    if(*cursor!='\\'){output+=*cursor++;continue;}
    ++cursor;if(!*cursor)break;const char escaped=*cursor++;
    if(escaped=='n')output+='\n';else if(escaped=='r')output+='\r';else if(escaped=='t')output+='\t';
    else if(escaped=='\"'||escaped=='\\'||escaped=='/')output+=escaped;
    else if(escaped=='u'){
      uint32_t codepoint=0;bool valid=true;
      for(int i=0;i<4;++i){const int value=hexValue(cursor[i]);if(value<0){valid=false;break;}codepoint=(codepoint<<4)|value;}
      if(valid){appendUtf8(output,codepoint);cursor+=4;}
    }
  }
  return output;
}
void showUserTranscript(const String& text,const char* source){
  if(text.length()==0)return;userTranscript=text;
  Serial.printf("User transcript (%s): %s\n",source,userTranscript.c_str());
  if(screen==Screen::TALK)drawTalk();
}
void showAssistantTranscript(const String& text){
  if(text.length()==0)return;assistantTranscript=text;
  Serial.printf("Assistant transcript: %s\n",assistantTranscript.c_str());
  if(screen==Screen::TALK)drawTalk();
}

void endConversation(){
  Serial.println("END_CONVERSATION_CALLED");
  if(M5.Mic.isEnabled())M5.Mic.end(); if(M5.Speaker.isEnabled())M5.Speaker.end();
  if(!DEMO_MODE){sendEvent("{\"type\":\"disconnect\"}");Serial.println("WS_DISCONNECT_REQUESTED");ws.disconnect();WiFi.disconnect(false);}
  replyBytes=0; replyEnded=false; playbackActive=false;userTranscript="";assistantTranscript="";state=State::OFF;
}
void playReply(){
  if(M5.Speaker.isPlaying())return;
  if(DEMO_MODE){
    if(state!=State::THINKING||replyBytes==0)return;
    const uint32_t elapsed=millis()-demoThinkingAt;
    if(!demoTranscriptShown&&elapsed>=DEMO_TRANSCRIPT_MS){demoTranscriptShown=true;showUserTranscript(String(DEMO_TRANSCRIPT),"demo");}
    if(elapsed<DEMO_THINKING_MS)return;
    M5.Speaker.begin();M5.Speaker.setVolume(160);
    playbackActive=M5.Speaker.playRaw(replyAudio,replyBytes/sizeof(int16_t),INPUT_RATE,false,1,0);
    Serial.printf("Demo playback START: %u samples, %u bytes\n",replyBytes/sizeof(int16_t),replyBytes);
    setState(playbackActive?State::SPEAKING:State::ERROR);
    return;
  }
  if(!replyEnded||replyBytes==0)return;
  replyEnded=false; M5.Speaker.begin(); M5.Speaker.setVolume(160);
  playbackActive=M5.Speaker.playRaw(replyAudio,replyBytes/2,OUTPUT_RATE,false,1,0); setState(State::SPEAKING);
}
void handleText(const char* text){
  Serial.printf("Gateway: %s\n",text);
  if(strstr(text,"\"type\":\"device_connected\"")||strstr(text,"\"type\":\"listening\"")){
    if(strstr(text,"\"type\":\"device_connected\""))Serial.println("Gateway event: device_connected");
    if(strstr(text,"\"type\":\"listening\""))Serial.println("Gateway event: listening");
    if(state!=State::SPEAKING&&state!=State::RECORDING)setState(State::LISTENING);
  }else if(strstr(text,"\"type\":\"thinking\"")){replyBytes=0;replyEnded=false;assistantTranscript="";setState(State::THINKING);
  }else if(strstr(text,"\"type\":\"speaking\"")){replyBytes=0;setState(State::SPEAKING);
  }else if(strstr(text,"\"type\":\"assistant_audio_end\"")){replyEnded=true;
  }else if(strstr(text,"\"type\":\"user_transcript\"")){showUserTranscript(jsonStringField(text,"text"),"gateway");
  }else if(strstr(text,"\"type\":\"assistant_transcript\"")){showAssistantTranscript(jsonStringField(text,"text"));
  }else if(strstr(text,"\"type\":\"error\"")){setError("gateway_event_error");}
}
void wsEvent(WStype_t type,uint8_t* payload,size_t length){
  switch(type){
    case WStype_CONNECTED: Serial.println("Gateway WebSocket connected."); break;
    case WStype_TEXT: {String message;message.reserve(length+1);message.concat(reinterpret_cast<char*>(payload),length);handleText(message.c_str());break;}
    case WStype_BIN:
      if(replyAudio&&replyBytes+length<=MAX_REPLY_BYTES){memcpy(reinterpret_cast<uint8_t*>(replyAudio)+replyBytes,payload,length);replyBytes+=length;}
      else{Serial.println("Assistant audio buffer overflow.");setError("assistant_audio_buffer_overflow");} break;
    case WStype_DISCONNECTED: {
      int httpStatus=0;
      for(size_t i=0;i+8<=length;++i){
        if(memcmp(payload+i,"HTTP ",5)==0&&payload[i+5]>='0'&&payload[i+5]<='9'&&payload[i+6]>='0'&&payload[i+6]<='9'&&payload[i+7]>='0'&&payload[i+7]<='9'){
          httpStatus=(payload[i+5]-'0')*100+(payload[i+6]-'0')*10+(payload[i+7]-'0');break;
        }
      }
      if(httpStatus>0)Serial.printf("Gateway WebSocket disconnected. reason=HTTP %d\n",httpStatus);
      else Serial.println("Gateway WebSocket disconnected.");
      if(screen==Screen::TALK&&state!=State::OFF)setError("websocket_disconnected");break;
    }
    case WStype_ERROR: Serial.println("Gateway WebSocket error. type=WStype_ERROR"); setError("websocket_error"); break;
    default: break;
  }
}
void connectConversation(){
  Serial.println("Starting conversation...");
  setState(State::CONNECTING);
  if(DEMO_MODE){demoConnectingAt=millis();Serial.println("DEMO MODE: network disabled.");return;}
  if(!connectWiFiWithFallback()){setError("wifi_connection_failed");return;}
  Serial.println("Wi-Fi connected.");Serial.print("IP: ");Serial.println(WiFi.localIP());
  Serial.printf("DNS resolving... host=%s\n",VOICE_AGENT_HOST);
  IPAddress gatewayIp;
  if(WiFi.hostByName(VOICE_AGENT_HOST,gatewayIp)){Serial.print("DNS resolved: ");Serial.println(gatewayIp);}
  else{Serial.println("DNS resolution failed.");}
  static String auth=String("Authorization: Bearer ")+VOICE_AGENT_TOKEN;
  ws.setExtraHeaders(auth.c_str());
  Serial.println("Gateway TLS/WSS connecting...");
  ws.beginSslWithCA(VOICE_AGENT_HOST,VOICE_AGENT_PORT,VOICE_AGENT_PATH,VOICE_AGENT_CA_CERT);
  ws.onEvent(wsEvent); ws.setReconnectInterval(5000);
}
void startRecording(){
  if(M5.Speaker.isEnabled())M5.Speaker.end();
  if(!M5.Mic.begin()){Serial.println("Microphone start failed.");setState(State::ERROR);return;}
  if(DEMO_MODE){replyBytes=0;lastMicLevelAt=0;currentMicLevel=0;demoTranscriptShown=false;userTranscript="";Serial.println("Demo recording START: PCM16 mono 16000 Hz.");}
  else{sendEvent("{\"type\":\"audio_start\"}");}
  setState(State::RECORDING);
}
void stopRecording(){
  while(M5.Mic.isRecording())delay(1);M5.Mic.end();
  if(DEMO_MODE){
    const uint32_t samples=replyBytes/sizeof(int16_t);
    Serial.printf("Demo recording STOP: %u samples, %u bytes, %u ms.\n",samples,replyBytes,samples*1000/INPUT_RATE);
    if(replyBytes==0){setState(State::ERROR);return;}
    demoThinkingAt=millis();
  }else{sendEvent("{\"type\":\"audio_end\"}");}
  setState(State::THINKING);
}

void recordDemoFrame(){
  if(!M5.Mic.record(micFrame,FRAME_SAMPLES,INPUT_RATE,false))return;
  while(M5.Mic.isRecording())delay(1);
  const size_t frameBytes=sizeof(micFrame);
  if(replyBytes+frameBytes>DEMO_MAX_RECORD_BYTES){
    Serial.println("Demo recording reached 10 second limit.");
    stopRecording();
    return;
  }
  memcpy(reinterpret_cast<uint8_t*>(replyAudio)+replyBytes,micFrame,frameBytes);
  replyBytes+=frameBytes;
  const uint32_t now=millis();
  if(lastMicLevelAt==0||(uint32_t)(now-lastMicLevelAt)>=MIC_LEVEL_INTERVAL_MS){
    uint32_t sum=0;
    for(size_t i=0;i<FRAME_SAMPLES;++i){const int32_t sample=micFrame[i];sum+=sample<0?-sample:sample;}
    currentMicLevel=sum/FRAME_SAMPLES;drawLevelMeter(currentMicLevel);
    Serial.printf("Mic level: %u, recorded: %u ms\n",currentMicLevel,(replyBytes/sizeof(int16_t))*1000/INPUT_RATE);
    lastMicLevelAt=now;
  }
}
}

void setup(){
  Serial.begin(115200);
  const uint32_t serialDeadline = millis() + 5000;
  while (!Serial && (int32_t)(serialDeadline - millis()) > 0) {
    delay(10);
  }
  Serial.println("BOOT");
  Serial.printf("Mode: %s\n", DEMO_MODE ? "DEMO" : "PRODUCTION");
  Serial.flush();
  auto cfg=M5.config();cfg.internal_mic=true;cfg.internal_spk=true;M5.begin(cfg);M5.Display.setRotation(1);
  replyAudio=static_cast<int16_t*>(ps_malloc(MAX_REPLY_BYTES));if(!replyAudio){Serial.println("PSRAM allocation failed.");setError("psram_allocation_failed");}
  drawHome();Serial.printf("Tsunagu CoreS3 Lite ready. Mode: %s\n",DEMO_MODE?"DEMO":"PRODUCTION");
}
void loop(){
  M5.update();ws.loop();
  if(DEMO_MODE&&state==State::CONNECTING&&(uint32_t)(millis()-demoConnectingAt)>=DEMO_CONNECTING_MS)setState(State::LISTENING);
  if(DEMO_MODE&&state==State::RECORDING)recordDemoFrame();
  else if(!DEMO_MODE&&state==State::RECORDING&&M5.Mic.record(micFrame,FRAME_SAMPLES,INPUT_RATE)){
    while(M5.Mic.isRecording())delay(1);if(ws.isConnected())ws.sendBIN(reinterpret_cast<uint8_t*>(micFrame),sizeof(micFrame));
  }
  playReply();
  if(playbackActive&&!M5.Speaker.isPlaying()){playbackActive=false;M5.Speaker.end();replyBytes=0;Serial.println("Playback finished.");setState(State::LISTENING);}
  auto t=M5.Touch.getDetail();if(t.wasPressed()){
    if(screen==Screen::HOME&&inRect(t.x,t.y,START_X,START_Y,START_W,START_H)){Serial.println("BUTTON_PRESSED");screen=Screen::TALK;drawTalk();connectConversation();}
    else if(screen==Screen::TALK&&inRect(t.x,t.y,BACK_X,BACK_Y,BACK_W,BACK_H)){Serial.println("BACK_TRIGGERED");endConversation();screen=Screen::HOME;drawHome();}
    else if(screen==Screen::TALK&&inCircle(t.x,t.y,REC_X,REC_Y,REC_R)){if(state==State::LISTENING)startRecording();else if(state==State::RECORDING)stopRecording();}
  }
  delay(2);
}
