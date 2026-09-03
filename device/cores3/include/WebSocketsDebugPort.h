#pragma once

#ifdef __cplusplus

#include <Arduino.h>
#include <cstdarg>
#include <cstdio>
#include <cstring>

class SafeWebSocketsDebugPortClass {
 public:
  size_t printf(const char* format, ...) {
    // The upstream debug stream prints complete HTTP handshakes and text
    // payloads. Suppress those lines so credentials and transcripts never
    // enter Serial logs; frame headers and protocol-error paths remain visible.
    if (std::strstr(format, "handshake %s") != nullptr ||
        std::strstr(format, "text: %s") != nullptr) {
      return 0;
    }
    char output[320];
    va_list args;
    va_start(args, format);
    const int written = std::vsnprintf(output, sizeof(output), format, args);
    va_end(args);
    if (written <= 0) return 0;
    Serial.print(output);
    return static_cast<size_t>(written);
  }

  void flush() { Serial.flush(); }
};

extern SafeWebSocketsDebugPortClass webSocketsDebugPort;

#endif
