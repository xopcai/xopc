#pragma once

#include <cstddef>
#include <cstdint>

namespace xopc {

class OhAacM4aRecorder {
 public:
  OhAacM4aRecorder();
  ~OhAacM4aRecorder();

  OhAacM4aRecorder(const OhAacM4aRecorder&) = delete;
  OhAacM4aRecorder& operator=(const OhAacM4aRecorder&) = delete;

  bool Open(int32_t fd, int32_t sampleRate = 16000, int32_t bitRate = 32000);
  bool Feed(const uint8_t* pcmBytes, size_t byteLength);
  bool Finish();
  void Abort();

 private:
  struct Impl;
  Impl* impl_;
};

}  // namespace xopc
