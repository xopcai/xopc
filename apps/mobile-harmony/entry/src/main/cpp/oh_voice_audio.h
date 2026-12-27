#ifndef XOPC_OH_VOICE_AUDIO_H
#define XOPC_OH_VOICE_AUDIO_H

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include <ohaudio/native_audiocapturer.h>
#include <ohaudio/native_audiorenderer.h>
#include <ohaudio/native_audiostreambuilder.h>

#ifdef XOPC_LINK_FFI_LINKED
#include "xopc_link_ffi.h"
#endif

namespace xopc {

struct OhVoiceAudioStartResult {
  bool ok = false;
  bool captureFast = false;
  bool playbackFast = false;
  int32_t sampleRateIn = 16000;
  int32_t sampleRateOut = 24000;
  std::string error;
};

/**
 * Low-latency HarmonyOS OHAudio voice engine wired directly to `xopc_voice_*` FFI.
 *
 * Audio callbacks execute on native OHAudio real-time threads with pre-allocated buffers
 * and zero ArkTS main-thread scheduling or buffer copies.
 */
class OhVoiceAudioEngine {
 public:
  static constexpr int32_t kDefaultCaptureSampleRate = 16000;
  static constexpr int32_t kDefaultPlaybackSampleRate = 24000;
  static constexpr int32_t kFrameDurationMs = 20;
  static constexpr size_t kMaxFrameSamples = 960;
  static constexpr size_t kCaptureAccumCapacity = kMaxFrameSamples * 8;
  static constexpr size_t kPlaybackPendingCapacity = kMaxFrameSamples * 4;

#ifdef XOPC_LINK_FFI_LINKED
  OhVoiceAudioEngine(
      std::shared_ptr<XopcVoiceHandle> voiceHandle,
      int32_t defaultSampleRateIn = kDefaultCaptureSampleRate,
      int32_t defaultSampleRateOut = kDefaultPlaybackSampleRate);
#else
  OhVoiceAudioEngine(
      int32_t defaultSampleRateIn = kDefaultCaptureSampleRate,
      int32_t defaultSampleRateOut = kDefaultPlaybackSampleRate);
#endif

  ~OhVoiceAudioEngine();

  OhVoiceAudioEngine(const OhVoiceAudioEngine&) = delete;
  OhVoiceAudioEngine& operator=(const OhVoiceAudioEngine&) = delete;

  OhVoiceAudioStartResult StartAudio(int32_t sampleRateIn = 0, int32_t sampleRateOut = 0);
  void StopAudio();
  void SetMuted(bool muted);
  uint32_t BargeInFade(uint32_t streamId, uint16_t fadeMs);
  int32_t UpdateEpoch(uint16_t newEpoch);
  std::string GetStatsJson();
  void Close();

 private:
  void StopAudioLocked();
  void HandleCapturerRead(const void* audioData, int32_t audioDataSize);
  OH_AudioData_Callback_Result HandleRendererWrite(void* audioData, int32_t audioDataSize);
  void HandleCapturerInterrupt(OH_AudioInterrupt_Hint hint);
  void HandleRendererInterrupt(OH_AudioRenderer* renderer, OH_AudioInterrupt_Hint hint);

  static void OnCapturerReadData(
      OH_AudioCapturer* capturer,
      void* userData,
      void* audioData,
      int32_t audioDataSize);
  static void OnCapturerInterrupt(
      OH_AudioCapturer* capturer,
      void* userData,
      OH_AudioInterrupt_ForceType type,
      OH_AudioInterrupt_Hint hint);
  static void OnCapturerError(
      OH_AudioCapturer* capturer,
      void* userData,
      OH_AudioStream_Result error);

  static OH_AudioData_Callback_Result OnRendererWriteData(
      OH_AudioRenderer* renderer,
      void* userData,
      void* audioData,
      int32_t audioDataSize);
  static void OnRendererInterrupt(
      OH_AudioRenderer* renderer,
      void* userData,
      OH_AudioInterrupt_ForceType type,
      OH_AudioInterrupt_Hint hint);
  static void OnRendererError(
      OH_AudioRenderer* renderer,
      void* userData,
      OH_AudioStream_Result error);

  static int32_t SanitizeSampleRate(int32_t rate, int32_t fallback);
  static size_t SamplesPer20Ms(int32_t sampleRate);

  std::mutex lifecycleMutex_;
  std::mutex handleMutex_;

#ifdef XOPC_LINK_FFI_LINKED
  std::shared_ptr<XopcVoiceHandle> voiceHandle_;
  // Immutable while OHAudio streams are running; cleared only after StopAudioLocked().
  XopcVoiceHandle* rawVoiceHandle_ = nullptr;
#endif

  OH_AudioCapturer* capturer_ = nullptr;
  OH_AudioRenderer* renderer_ = nullptr;

#ifdef XOPC_LINK_FFI_LINKED
  int32_t defaultSampleRateIn_ = kDefaultCaptureSampleRate;
  int32_t defaultSampleRateOut_ = kDefaultPlaybackSampleRate;
  int32_t activeSampleRateIn_ = kDefaultCaptureSampleRate;
  int32_t activeSampleRateOut_ = kDefaultPlaybackSampleRate;
  size_t captureFrameSamples_ = 320;
  size_t playbackFrameSamples_ = 480;
#endif

  std::atomic<bool> running_{false};
  std::atomic<bool> muted_{true};
  std::atomic<bool> captureFast_{false};
  std::atomic<bool> playbackFast_{false};
  std::atomic<bool> captureNeedsStartFlag_{true};
  std::atomic<bool> playbackResetPending_{false};
  std::atomic<uint32_t> captureStreamId_{1};
  std::atomic<uint32_t> lastPlaybackStreamId_{0};
  std::atomic<uint32_t> lastPlayedMs_{0};
  std::atomic<uint8_t> lastPlaybackState_{0};
  std::atomic<uint64_t> captureFramesPushed_{0};
  std::atomic<uint64_t> captureDtxFrames_{0};
  std::atomic<uint64_t> captureErrors_{0};
  std::atomic<uint64_t> playbackFramesPolled_{0};
  std::atomic<uint64_t> playbackErrors_{0};

#ifdef XOPC_LINK_FFI_LINKED
  // Pre-allocated real-time callback buffers (audio thread exclusive while running_).
  std::vector<int16_t> captureAccum_;
  size_t captureAccumCount_ = 0;
  uint32_t captureTimestampMs_ = 0;

  std::vector<int16_t> playbackPending_;
  size_t playbackPendingRead_ = 0;
  size_t playbackPendingWrite_ = 0;
  std::vector<int16_t> playbackPollFrame_;
#endif
};

}  // namespace xopc

#endif  // XOPC_OH_VOICE_AUDIO_H
