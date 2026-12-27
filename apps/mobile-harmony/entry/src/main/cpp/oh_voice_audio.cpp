#include "oh_voice_audio.h"

#include <algorithm>
#include <cstring>
#include <sstream>
#include <utility>

#include <hilog/log.h>

namespace xopc {

namespace {

constexpr unsigned int kLogDomain = 0x0000;
constexpr const char* kLogTag = "XopcVoiceNative";

#ifdef XOPC_LINK_FFI_LINKED
constexpr uint8_t kXop4FlagStart = 0x01;

OH_AudioCapturer* CreateCapturerStream(
    int32_t sampleRate,
    int32_t frameSamples,
    OH_AudioStream_LatencyMode latencyMode,
    OH_AudioCapturer_OnReadDataCallback onRead,
    OH_AudioCapturer_OnInterruptCallback onInterrupt,
    OH_AudioCapturer_OnErrorCallback onError,
    void* userData,
    OH_AudioStream_Result* outError) {
  OH_AudioStreamBuilder* builder = nullptr;
  OH_AudioStream_Result res = OH_AudioStreamBuilder_Create(&builder, AUDIOSTREAM_TYPE_CAPTURER);
  if (res != AUDIOSTREAM_SUCCESS || builder == nullptr) {
    if (outError != nullptr) *outError = res;
    return nullptr;
  }

  OH_AudioStreamBuilder_SetSamplingRate(builder, sampleRate);
  OH_AudioStreamBuilder_SetChannelCount(builder, 1);
  OH_AudioStreamBuilder_SetSampleFormat(builder, AUDIOSTREAM_SAMPLE_S16LE);
  OH_AudioStreamBuilder_SetEncodingType(builder, AUDIOSTREAM_ENCODING_TYPE_RAW);
  OH_AudioStreamBuilder_SetLatencyMode(builder, latencyMode);
  OH_AudioStreamBuilder_SetCapturerInfo(builder, AUDIOSTREAM_SOURCE_TYPE_VOICE_COMMUNICATION);
  // Best-effort 20 ms callback hint; ring accumulation handles any HAL callback frame size.
  (void)OH_AudioStreamBuilder_SetFrameSizeInCallback(builder, frameSamples);
  OH_AudioStreamBuilder_SetCapturerReadDataCallback(builder, onRead, userData);
  OH_AudioStreamBuilder_SetCapturerInterruptCallback(builder, onInterrupt, userData);
  OH_AudioStreamBuilder_SetCapturerErrorCallback(builder, onError, userData);

  OH_AudioCapturer* capturer = nullptr;
  res = OH_AudioStreamBuilder_GenerateCapturer(builder, &capturer);
  OH_AudioStreamBuilder_Destroy(builder);
  if (outError != nullptr) *outError = res;
  return res == AUDIOSTREAM_SUCCESS ? capturer : nullptr;
}

OH_AudioRenderer* CreateRendererStream(
    int32_t sampleRate,
    int32_t frameSamples,
    OH_AudioStream_LatencyMode latencyMode,
    OH_AudioRenderer_OnWriteDataCallback onWrite,
    OH_AudioRenderer_OnInterruptCallback onInterrupt,
    OH_AudioRenderer_OnErrorCallback onError,
    void* userData,
    OH_AudioStream_Result* outError) {
  OH_AudioStreamBuilder* builder = nullptr;
  OH_AudioStream_Result res = OH_AudioStreamBuilder_Create(&builder, AUDIOSTREAM_TYPE_RENDERER);
  if (res != AUDIOSTREAM_SUCCESS || builder == nullptr) {
    if (outError != nullptr) *outError = res;
    return nullptr;
  }

  OH_AudioStreamBuilder_SetSamplingRate(builder, sampleRate);
  OH_AudioStreamBuilder_SetChannelCount(builder, 1);
  OH_AudioStreamBuilder_SetSampleFormat(builder, AUDIOSTREAM_SAMPLE_S16LE);
  OH_AudioStreamBuilder_SetEncodingType(builder, AUDIOSTREAM_ENCODING_TYPE_RAW);
  OH_AudioStreamBuilder_SetLatencyMode(builder, latencyMode);
  OH_AudioStreamBuilder_SetRendererInfo(builder, AUDIOSTREAM_USAGE_VOICE_COMMUNICATION);
  OH_AudioStreamBuilder_SetRendererPrivacy(builder, AUDIO_STREAM_PRIVACY_TYPE_PRIVATE);
  OH_AudioStreamBuilder_SetRendererInterruptMode(builder, AUDIOSTREAM_INTERRUPT_MODE_INDEPENDENT);
  // Best-effort 20 ms callback hint; pending buffer handles any HAL callback frame size.
  (void)OH_AudioStreamBuilder_SetFrameSizeInCallback(builder, frameSamples);
  OH_AudioStreamBuilder_SetRendererWriteDataCallback(builder, onWrite, userData);
  OH_AudioStreamBuilder_SetRendererInterruptCallback(builder, onInterrupt, userData);
  OH_AudioStreamBuilder_SetRendererErrorCallback(builder, onError, userData);

  OH_AudioRenderer* renderer = nullptr;
  res = OH_AudioStreamBuilder_GenerateRenderer(builder, &renderer);
  OH_AudioStreamBuilder_Destroy(builder);
  if (outError != nullptr) *outError = res;
  return res == AUDIOSTREAM_SUCCESS ? renderer : nullptr;
}
#endif

}  // namespace

#ifdef XOPC_LINK_FFI_LINKED
OhVoiceAudioEngine::OhVoiceAudioEngine(
    std::shared_ptr<XopcVoiceHandle> voiceHandle,
    int32_t defaultSampleRateIn,
    int32_t defaultSampleRateOut)
    : voiceHandle_(std::move(voiceHandle)),
      rawVoiceHandle_(voiceHandle_.get()),
      defaultSampleRateIn_(SanitizeSampleRate(defaultSampleRateIn, kDefaultCaptureSampleRate)),
      defaultSampleRateOut_(SanitizeSampleRate(defaultSampleRateOut, kDefaultPlaybackSampleRate)),
      activeSampleRateIn_(defaultSampleRateIn_),
      activeSampleRateOut_(defaultSampleRateOut_),
      captureFrameSamples_(SamplesPer20Ms(defaultSampleRateIn_)),
      playbackFrameSamples_(SamplesPer20Ms(defaultSampleRateOut_)),
      captureAccum_(kCaptureAccumCapacity, 0),
      playbackPending_(kPlaybackPendingCapacity, 0),
      playbackPollFrame_(kMaxFrameSamples, 0) {}
#else
OhVoiceAudioEngine::OhVoiceAudioEngine(
    int32_t /*defaultSampleRateIn*/,
    int32_t /*defaultSampleRateOut*/) {}
#endif

OhVoiceAudioEngine::~OhVoiceAudioEngine() {
  Close();
}

int32_t OhVoiceAudioEngine::SanitizeSampleRate(int32_t rate, int32_t fallback) {
  if (rate == 16000 || rate == 24000 || rate == 48000) {
    return rate;
  }
  return fallback;
}

size_t OhVoiceAudioEngine::SamplesPer20Ms(int32_t sampleRate) {
  const size_t samples = static_cast<size_t>((sampleRate * kFrameDurationMs) / 1000);
  return std::min(std::max<size_t>(samples, 160), kMaxFrameSamples);
}

OhVoiceAudioStartResult OhVoiceAudioEngine::StartAudio(int32_t sampleRateIn, int32_t sampleRateOut) {
  OhVoiceAudioStartResult result;
#ifndef XOPC_LINK_FFI_LINKED
  (void)sampleRateIn;
  (void)sampleRateOut;
  result.error = "XOPC_LINK_NATIVE_UNAVAILABLE";
  return result;
#else
  std::lock_guard<std::mutex> lock(lifecycleMutex_);
  StopAudioLocked();

  if (rawVoiceHandle_ == nullptr) {
    result.error = "VOICE_HANDLE_CLOSED";
    return result;
  }

  activeSampleRateIn_ = SanitizeSampleRate(sampleRateIn, defaultSampleRateIn_);
  activeSampleRateOut_ = SanitizeSampleRate(sampleRateOut, defaultSampleRateOut_);
  captureFrameSamples_ = SamplesPer20Ms(activeSampleRateIn_);
  playbackFrameSamples_ = SamplesPer20Ms(activeSampleRateOut_);
  captureAccumCount_ = 0;
  captureTimestampMs_ = 0;
  playbackPendingRead_ = 0;
  playbackPendingWrite_ = 0;
  captureNeedsStartFlag_.store(true, std::memory_order_release);
  playbackResetPending_.store(false, std::memory_order_release);

  OH_AudioStream_Result renErr = AUDIOSTREAM_SUCCESS;
  renderer_ = CreateRendererStream(
      activeSampleRateOut_,
      static_cast<int32_t>(playbackFrameSamples_),
      AUDIOSTREAM_LATENCY_MODE_FAST,
      &OhVoiceAudioEngine::OnRendererWriteData,
      &OhVoiceAudioEngine::OnRendererInterrupt,
      &OhVoiceAudioEngine::OnRendererError,
      this,
      &renErr);
  if (renderer_ == nullptr) {
    OH_LOG_Print(LOG_APP, LOG_WARN, kLogDomain, kLogTag,
        "Fast renderer init failed (%{public}d); retrying normal latency mode", static_cast<int>(renErr));
    renderer_ = CreateRendererStream(
        activeSampleRateOut_,
        static_cast<int32_t>(playbackFrameSamples_),
        AUDIOSTREAM_LATENCY_MODE_NORMAL,
        &OhVoiceAudioEngine::OnRendererWriteData,
        &OhVoiceAudioEngine::OnRendererInterrupt,
        &OhVoiceAudioEngine::OnRendererError,
        this,
        &renErr);
  }
  if (renderer_ == nullptr) {
    result.error = "OHAUDIO_RENDERER_CREATE_FAILED";
    return result;
  }

  OH_AudioStream_Result capErr = AUDIOSTREAM_SUCCESS;
  capturer_ = CreateCapturerStream(
      activeSampleRateIn_,
      static_cast<int32_t>(captureFrameSamples_),
      AUDIOSTREAM_LATENCY_MODE_FAST,
      &OhVoiceAudioEngine::OnCapturerReadData,
      &OhVoiceAudioEngine::OnCapturerInterrupt,
      &OhVoiceAudioEngine::OnCapturerError,
      this,
      &capErr);
  if (capturer_ == nullptr) {
    OH_LOG_Print(LOG_APP, LOG_WARN, kLogDomain, kLogTag,
        "Fast capturer init failed (%{public}d); retrying normal latency mode", static_cast<int>(capErr));
    capturer_ = CreateCapturerStream(
        activeSampleRateIn_,
        static_cast<int32_t>(captureFrameSamples_),
        AUDIOSTREAM_LATENCY_MODE_NORMAL,
        &OhVoiceAudioEngine::OnCapturerReadData,
        &OhVoiceAudioEngine::OnCapturerInterrupt,
        &OhVoiceAudioEngine::OnCapturerError,
        this,
        &capErr);
  }
  if (capturer_ == nullptr) {
    StopAudioLocked();
    result.error = "OHAUDIO_CAPTURER_CREATE_FAILED";
    return result;
  }

  OH_AudioStream_LatencyMode capMode = AUDIOSTREAM_LATENCY_MODE_NORMAL;
  OH_AudioStream_LatencyMode renMode = AUDIOSTREAM_LATENCY_MODE_NORMAL;
  if (OH_AudioCapturer_GetLatencyMode(capturer_, &capMode) == AUDIOSTREAM_SUCCESS) {
    captureFast_.store(capMode == AUDIOSTREAM_LATENCY_MODE_FAST, std::memory_order_release);
  }
  if (OH_AudioRenderer_GetLatencyMode(renderer_, &renMode) == AUDIOSTREAM_SUCCESS) {
    playbackFast_.store(renMode == AUDIOSTREAM_LATENCY_MODE_FAST, std::memory_order_release);
  }

  running_.store(true, std::memory_order_release);

  const OH_AudioStream_Result renStart = OH_AudioRenderer_Start(renderer_);
  if (renStart != AUDIOSTREAM_SUCCESS) {
    OH_LOG_Print(LOG_APP, LOG_ERROR, kLogDomain, kLogTag,
        "OH_AudioRenderer_Start failed: %{public}d", static_cast<int>(renStart));
    StopAudioLocked();
    result.error = "OHAUDIO_RENDERER_START_FAILED";
    return result;
  }

  const OH_AudioStream_Result capStart = OH_AudioCapturer_Start(capturer_);
  if (capStart != AUDIOSTREAM_SUCCESS) {
    OH_LOG_Print(LOG_APP, LOG_ERROR, kLogDomain, kLogTag,
        "OH_AudioCapturer_Start failed: %{public}d", static_cast<int>(capStart));
    StopAudioLocked();
    result.error = "OHAUDIO_CAPTURER_START_FAILED";
    return result;
  }

  OH_LOG_Print(LOG_APP, LOG_INFO, kLogDomain, kLogTag,
      "OHAudio started: in=%{public}dHz(fast=%{public}d), out=%{public}dHz(fast=%{public}d)",
      activeSampleRateIn_, captureFast_.load(std::memory_order_acquire) ? 1 : 0,
      activeSampleRateOut_, playbackFast_.load(std::memory_order_acquire) ? 1 : 0);

  result.ok = true;
  result.captureFast = captureFast_.load(std::memory_order_acquire);
  result.playbackFast = playbackFast_.load(std::memory_order_acquire);
  result.sampleRateIn = activeSampleRateIn_;
  result.sampleRateOut = activeSampleRateOut_;
  return result;
#endif
}

void OhVoiceAudioEngine::StopAudio() {
  std::lock_guard<std::mutex> lock(lifecycleMutex_);
  StopAudioLocked();
}

void OhVoiceAudioEngine::StopAudioLocked() {
  running_.store(false, std::memory_order_release);
  captureFast_.store(false, std::memory_order_release);
  playbackFast_.store(false, std::memory_order_release);

  if (capturer_ != nullptr) {
    (void)OH_AudioCapturer_Stop(capturer_);
    (void)OH_AudioCapturer_Release(capturer_);
    capturer_ = nullptr;
  }
  if (renderer_ != nullptr) {
    (void)OH_AudioRenderer_Stop(renderer_);
    (void)OH_AudioRenderer_Release(renderer_);
    renderer_ = nullptr;
  }
#ifdef XOPC_LINK_FFI_LINKED
  captureAccumCount_ = 0;
  playbackPendingRead_ = 0;
  playbackPendingWrite_ = 0;
#endif
}

void OhVoiceAudioEngine::SetMuted(bool muted) {
  const bool previous = muted_.exchange(muted, std::memory_order_acq_rel);
  if (previous && !muted) {
    captureStreamId_.fetch_add(1, std::memory_order_relaxed);
    captureNeedsStartFlag_.store(true, std::memory_order_release);
  }
}

uint32_t OhVoiceAudioEngine::BargeInFade(uint32_t streamId, uint16_t fadeMs) {
#ifdef XOPC_LINK_FFI_LINKED
  std::shared_ptr<XopcVoiceHandle> handle;
  {
    std::lock_guard<std::mutex> lock(handleMutex_);
    handle = voiceHandle_;
  }
  if (handle == nullptr) {
    return 0;
  }
  const uint32_t targetStream = streamId != 0
      ? streamId
      : lastPlaybackStreamId_.load(std::memory_order_acquire);
  const uint16_t clampedFadeMs = fadeMs > 100 ? 100 : fadeMs;
  const uint32_t playedMs = xopc_voice_barge_in_fade(handle.get(), targetStream, clampedFadeMs);
  playbackResetPending_.store(true, std::memory_order_release);
  return playedMs;
#else
  (void)streamId;
  (void)fadeMs;
  return 0;
#endif
}

int32_t OhVoiceAudioEngine::UpdateEpoch(uint16_t newEpoch) {
#ifdef XOPC_LINK_FFI_LINKED
  std::shared_ptr<XopcVoiceHandle> handle;
  {
    std::lock_guard<std::mutex> lock(handleMutex_);
    handle = voiceHandle_;
  }
  if (handle == nullptr) {
    return -1;
  }
  return xopc_voice_update_epoch(handle.get(), newEpoch);
#else
  (void)newEpoch;
  return -1;
#endif
}

std::string OhVoiceAudioEngine::GetStatsJson() {
#ifdef XOPC_LINK_FFI_LINKED
  std::shared_ptr<XopcVoiceHandle> handle;
  {
    std::lock_guard<std::mutex> lock(handleMutex_);
    handle = voiceHandle_;
  }
  if (handle == nullptr) {
    return R"({"ok":false,"error":"VOICE_HANDLE_CLOSED"})";
  }
  char* rawJson = xopc_voice_get_stats_json(handle.get());
  std::string base = rawJson != nullptr ? std::string(rawJson) : R"({"ok":false,"error":"empty_ffi_response"})";
  if (rawJson != nullptr) {
    xopc_link_string_free(rawJson);
  }

  if (base.size() >= 2 && base.front() == '{' && base.back() == '}') {
    std::ostringstream oss;
    oss << base.substr(0, base.size() - 1)
        << R"(,"ohAudio":{"running":)" << (running_.load(std::memory_order_acquire) ? "true" : "false")
        << R"(,"muted":)" << (muted_.load(std::memory_order_acquire) ? "true" : "false")
        << R"(,"captureFast":)" << (captureFast_.load(std::memory_order_acquire) ? "true" : "false")
        << R"(,"playbackFast":)" << (playbackFast_.load(std::memory_order_acquire) ? "true" : "false")
        << R"(,"lastStreamId":)" << lastPlaybackStreamId_.load(std::memory_order_acquire)
        << R"(,"lastPlayedMs":)" << lastPlayedMs_.load(std::memory_order_acquire)
        << R"(,"lastPlaybackState":)" << static_cast<uint32_t>(lastPlaybackState_.load(std::memory_order_acquire))
        << R"(,"captureFrames":)" << captureFramesPushed_.load(std::memory_order_relaxed)
        << R"(,"captureDtxFrames":)" << captureDtxFrames_.load(std::memory_order_relaxed)
        << R"(,"captureErrors":)" << captureErrors_.load(std::memory_order_relaxed)
        << R"(,"playbackFrames":)" << playbackFramesPolled_.load(std::memory_order_relaxed)
        << R"(,"playbackErrors":)" << playbackErrors_.load(std::memory_order_relaxed)
        << "}}";
    return oss.str();
  }
  return base;
#else
  return R"({"ok":false,"error":"XOPC_LINK_NATIVE_UNAVAILABLE"})";
#endif
}

void OhVoiceAudioEngine::Close() {
  std::lock_guard<std::mutex> lock(lifecycleMutex_);
  StopAudioLocked();

#ifdef XOPC_LINK_FFI_LINKED
  std::shared_ptr<XopcVoiceHandle> toRelease;
  {
    std::lock_guard<std::mutex> handleLock(handleMutex_);
    toRelease = std::move(voiceHandle_);
    rawVoiceHandle_ = nullptr;
  }
  // Releases handle (calling xopc_voice_close) after OHAudio callbacks are completely stopped.
  toRelease.reset();
#endif
}

void OhVoiceAudioEngine::HandleCapturerRead(const void* audioData, int32_t audioDataSize) {
#ifndef XOPC_LINK_FFI_LINKED
  (void)audioData;
  (void)audioDataSize;
#else
  if (!running_.load(std::memory_order_acquire) || rawVoiceHandle_ == nullptr) {
    return;
  }
  if (muted_.load(std::memory_order_acquire)) {
    captureAccumCount_ = 0;
    return;
  }
  if (audioData == nullptr || audioDataSize <= 0) {
    return;
  }

  const size_t incomingSamples = static_cast<size_t>(audioDataSize) / sizeof(int16_t);
  if (incomingSamples == 0) {
    return;
  }

  const auto* src = static_cast<const int16_t*>(audioData);
  size_t srcOffset = 0;

  while (srcOffset < incomingSamples) {
    const size_t space = captureAccum_.size() - captureAccumCount_;
    if (space == 0) {
      captureAccumCount_ = 0;
      continue;
    }
    const size_t toCopy = std::min(space, incomingSamples - srcOffset);
    std::memcpy(captureAccum_.data() + captureAccumCount_, src + srcOffset, toCopy * sizeof(int16_t));
    captureAccumCount_ += toCopy;
    srcOffset += toCopy;

    while (captureAccumCount_ >= captureFrameSamples_) {
      const uint32_t streamId = captureStreamId_.load(std::memory_order_relaxed);
      const bool isStart = captureNeedsStartFlag_.exchange(false, std::memory_order_acq_rel);
      const uint8_t flags = isStart ? kXop4FlagStart : 0;
      captureTimestampMs_ += static_cast<uint32_t>(kFrameDurationMs);

      const int32_t rc = xopc_voice_push_capture_pcm(
          rawVoiceHandle_,
          streamId,
          captureAccum_.data(),
          captureFrameSamples_,
          flags,
          captureTimestampMs_);
      if (rc == 0) {
        captureFramesPushed_.fetch_add(1, std::memory_order_relaxed);
      } else if (rc == 1) {
        captureDtxFrames_.fetch_add(1, std::memory_order_relaxed);
      } else {
        captureErrors_.fetch_add(1, std::memory_order_relaxed);
      }

      const size_t remaining = captureAccumCount_ - captureFrameSamples_;
      if (remaining > 0) {
        std::memmove(
            captureAccum_.data(),
            captureAccum_.data() + captureFrameSamples_,
            remaining * sizeof(int16_t));
      }
      captureAccumCount_ = remaining;
    }
  }
#endif
}

OH_AudioData_Callback_Result OhVoiceAudioEngine::HandleRendererWrite(void* audioData, int32_t audioDataSize) {
  if (audioData == nullptr || audioDataSize <= 0) {
    return AUDIO_DATA_CALLBACK_RESULT_INVALID;
  }
#ifndef XOPC_LINK_FFI_LINKED
  std::memset(audioData, 0, static_cast<size_t>(audioDataSize));
  return AUDIO_DATA_CALLBACK_RESULT_VALID;
#else
  if (!running_.load(std::memory_order_acquire) || rawVoiceHandle_ == nullptr) {
    std::memset(audioData, 0, static_cast<size_t>(audioDataSize));
    return AUDIO_DATA_CALLBACK_RESULT_VALID;
  }

  if (playbackResetPending_.exchange(false, std::memory_order_acq_rel)) {
    playbackPendingRead_ = 0;
    playbackPendingWrite_ = 0;
  }

  const size_t samplesNeeded = static_cast<size_t>(audioDataSize) / sizeof(int16_t);
  auto* dst = static_cast<int16_t*>(audioData);
  size_t written = 0;

  while (written < samplesNeeded) {
    const size_t pendingAvail = playbackPendingWrite_ - playbackPendingRead_;
    if (pendingAvail > 0) {
      const size_t take = std::min(pendingAvail, samplesNeeded - written);
      std::memcpy(dst + written, playbackPending_.data() + playbackPendingRead_, take * sizeof(int16_t));
      playbackPendingRead_ += take;
      written += take;
      if (playbackPendingRead_ == playbackPendingWrite_) {
        playbackPendingRead_ = 0;
        playbackPendingWrite_ = 0;
      }
      continue;
    }

    uint32_t streamId = 0;
    uint32_t playedMs = 0;
    uint8_t state = 0;
    const int32_t polled = xopc_voice_poll_playback_pcm(
        rawVoiceHandle_,
        playbackPollFrame_.data(),
        playbackFrameSamples_,
        &streamId,
        &playedMs,
        &state);
    if (polled <= 0) {
      if (polled < 0) {
        playbackErrors_.fetch_add(1, std::memory_order_relaxed);
      }
      std::memset(dst + written, 0, (samplesNeeded - written) * sizeof(int16_t));
      break;
    }

    playbackFramesPolled_.fetch_add(1, std::memory_order_relaxed);
    if (streamId != 0) {
      lastPlaybackStreamId_.store(streamId, std::memory_order_release);
      lastPlayedMs_.store(playedMs, std::memory_order_release);
    }
    lastPlaybackState_.store(state, std::memory_order_release);

    const size_t polledSamples = std::min(static_cast<size_t>(polled), playbackPollFrame_.size());
    const size_t take = std::min(polledSamples, samplesNeeded - written);
    std::memcpy(dst + written, playbackPollFrame_.data(), take * sizeof(int16_t));
    written += take;

    const size_t leftover = polledSamples - take;
    if (leftover > 0 && leftover <= playbackPending_.size()) {
      std::memcpy(playbackPending_.data(), playbackPollFrame_.data() + take, leftover * sizeof(int16_t));
      playbackPendingRead_ = 0;
      playbackPendingWrite_ = leftover;
    }
  }

  return AUDIO_DATA_CALLBACK_RESULT_VALID;
#endif
}

void OhVoiceAudioEngine::HandleCapturerInterrupt(OH_AudioInterrupt_Hint hint) {
  OH_LOG_Print(LOG_APP, LOG_WARN, kLogDomain, kLogTag,
      "OHAudio capturer interrupt hint: %{public}d", static_cast<int>(hint));
}

void OhVoiceAudioEngine::HandleRendererInterrupt(OH_AudioRenderer* renderer, OH_AudioInterrupt_Hint hint) {
  OH_LOG_Print(LOG_APP, LOG_WARN, kLogDomain, kLogTag,
      "OHAudio renderer interrupt hint: %{public}d", static_cast<int>(hint));
  if (!running_.load(std::memory_order_acquire) || renderer == nullptr) {
    return;
  }
  if (hint == AUDIOSTREAM_INTERRUPT_HINT_DUCK) {
    (void)OH_AudioRenderer_SetVolumeWithRamp(renderer, 0.25f, 60);
  } else if (hint == AUDIOSTREAM_INTERRUPT_HINT_UNDUCK) {
    (void)OH_AudioRenderer_SetVolumeWithRamp(renderer, 1.0f, 120);
  }
}

void OhVoiceAudioEngine::OnCapturerReadData(
    OH_AudioCapturer* /*capturer*/,
    void* userData,
    void* audioData,
    int32_t audioDataSize) {
  auto* self = static_cast<OhVoiceAudioEngine*>(userData);
  if (self != nullptr) {
    self->HandleCapturerRead(audioData, audioDataSize);
  }
}

void OhVoiceAudioEngine::OnCapturerInterrupt(
    OH_AudioCapturer* /*capturer*/,
    void* userData,
    OH_AudioInterrupt_ForceType /*type*/,
    OH_AudioInterrupt_Hint hint) {
  auto* self = static_cast<OhVoiceAudioEngine*>(userData);
  if (self != nullptr) {
    self->HandleCapturerInterrupt(hint);
  }
}

void OhVoiceAudioEngine::OnCapturerError(
    OH_AudioCapturer* /*capturer*/,
    void* userData,
    OH_AudioStream_Result error) {
  auto* self = static_cast<OhVoiceAudioEngine*>(userData);
  if (self != nullptr) {
    self->captureErrors_.fetch_add(1, std::memory_order_relaxed);
  }
  OH_LOG_Print(LOG_APP, LOG_WARN, kLogDomain, kLogTag,
      "OHAudio capturer stream error: %{public}d", static_cast<int>(error));
}

OH_AudioData_Callback_Result OhVoiceAudioEngine::OnRendererWriteData(
    OH_AudioRenderer* /*renderer*/,
    void* userData,
    void* audioData,
    int32_t audioDataSize) {
  auto* self = static_cast<OhVoiceAudioEngine*>(userData);
  if (self == nullptr) {
    if (audioData != nullptr && audioDataSize > 0) {
      std::memset(audioData, 0, static_cast<size_t>(audioDataSize));
    }
    return AUDIO_DATA_CALLBACK_RESULT_VALID;
  }
  return self->HandleRendererWrite(audioData, audioDataSize);
}

void OhVoiceAudioEngine::OnRendererInterrupt(
    OH_AudioRenderer* renderer,
    void* userData,
    OH_AudioInterrupt_ForceType /*type*/,
    OH_AudioInterrupt_Hint hint) {
  auto* self = static_cast<OhVoiceAudioEngine*>(userData);
  if (self != nullptr) {
    self->HandleRendererInterrupt(renderer, hint);
  }
}

void OhVoiceAudioEngine::OnRendererError(
    OH_AudioRenderer* /*renderer*/,
    void* userData,
    OH_AudioStream_Result error) {
  auto* self = static_cast<OhVoiceAudioEngine*>(userData);
  if (self != nullptr) {
    self->playbackErrors_.fetch_add(1, std::memory_order_relaxed);
  }
  OH_LOG_Print(LOG_APP, LOG_WARN, kLogDomain, kLogTag,
      "OHAudio renderer stream error: %{public}d", static_cast<int>(error));
}

}  // namespace xopc
