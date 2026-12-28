#include "oh_aac_recorder.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstring>
#include <deque>
#include <mutex>
#include <vector>

#include <hilog/log.h>
#include <multimedia/player_framework/native_avbuffer.h>
#include <multimedia/player_framework/native_avcodec_audiocodec.h>
#include <multimedia/player_framework/native_avcodec_base.h>
#include <multimedia/player_framework/native_avformat.h>
#include <multimedia/player_framework/native_avmuxer.h>

namespace xopc {

namespace {
constexpr unsigned int kLogDomain = 0x0000;
constexpr const char* kLogTag = "XopcAacRecorder";
constexpr size_t kAacFrameSamples = 1024;
constexpr size_t kAacFrameBytes = kAacFrameSamples * 2; // 16-bit mono PCM
}  // namespace

struct InputSlot {
  uint32_t index = 0;
  OH_AVBuffer* buffer = nullptr;
};

struct OhAacM4aRecorder::Impl {
  OH_AVCodec* codec = nullptr;
  OH_AVMuxer* muxer = nullptr;
  int32_t sampleRate = 16000;
  int32_t bitRate = 48000;
  int32_t trackIndex = -1;
  bool muxerStarted = false;
  bool opened = false;
  bool closed = false;
  bool failed = false;
  bool eosReceived = false;
  int64_t totalSamplesSubmitted = 0;

  std::mutex mutex;
  std::condition_variable inputCv;
  std::condition_variable eosCv;
  std::deque<InputSlot> availableInputs;
  std::vector<uint8_t> pendingPcm;

  static void OnError(OH_AVCodec* /*codec*/, int32_t errorCode, void* userData) {
    auto* self = static_cast<Impl*>(userData);
    if (!self) return;
    OH_LOG_WARN(LOG_APP, "AAC encoder error: %{public}d", errorCode);
    {
      std::lock_guard<std::mutex> lock(self->mutex);
      self->failed = true;
      self->eosReceived = true;
    }
    self->inputCv.notify_all();
    self->eosCv.notify_all();
  }

  static void OnStreamChanged(OH_AVCodec* /*codec*/, OH_AVFormat* /*format*/, void* /*userData*/) {
    // Wait for CODEC_DATA (AudioSpecificConfig) or first encoded audio packet before starting muxer
    // so OH_MD_KEY_CODEC_CONFIG is guaranteed to be populated in the M4A track header.
  }

  static void OnNeedInputBuffer(OH_AVCodec* /*codec*/, uint32_t index, OH_AVBuffer* buffer, void* userData) {
    auto* self = static_cast<Impl*>(userData);
    if (!self || !buffer) return;
    {
      std::lock_guard<std::mutex> lock(self->mutex);
      if (self->closed || self->failed) return;
      self->availableInputs.push_back(InputSlot{index, buffer});
    }
    self->inputCv.notify_one();
  }

  static void OnNewOutputBuffer(OH_AVCodec* codec, uint32_t index, OH_AVBuffer* buffer, void* userData) {
    auto* self = static_cast<Impl*>(userData);
    if (!self || !buffer) return;

    OH_AVCodecBufferAttr attr{};
    OH_AVBuffer_GetBufferAttr(buffer, &attr);
    const bool isCodecData = (attr.flags & AVCODEC_BUFFER_FLAGS_CODEC_DATA) != 0;
    const bool isEos = (attr.flags & AVCODEC_BUFFER_FLAGS_EOS) != 0;

    {
      std::lock_guard<std::mutex> lock(self->mutex);
      if (!self->closed && !self->failed && self->muxer) {
        if (!self->muxerStarted) {
          OH_AVFormat* trackFmt = OH_AudioCodec_GetOutputDescription(codec);
          bool hasCodecConfig = false;
          if (isCodecData && attr.size > 0) {
            uint8_t* addr = OH_AVBuffer_GetAddr(buffer);
            if (addr && trackFmt) {
              OH_AVFormat_SetBuffer(trackFmt, OH_MD_KEY_CODEC_CONFIG, addr + attr.offset, attr.size);
              hasCodecConfig = true;
            }
          }
          if (trackFmt) {
            if (!hasCodecConfig && self->sampleRate == 16000) {
              // Standard ISO/IEC 14496-3 AudioSpecificConfig for AAC-LC (2), 16 kHz (index 8), mono (1).
              uint8_t asc[2] = {0x14, 0x08};
              uint8_t* existing = nullptr;
              size_t existingSize = 0;
              if (!OH_AVFormat_GetBuffer(trackFmt, OH_MD_KEY_CODEC_CONFIG, &existing, &existingSize) ||
                  existingSize == 0) {
                OH_AVFormat_SetBuffer(trackFmt, OH_MD_KEY_CODEC_CONFIG, asc, sizeof(asc));
              }
            }
            self->StartMuxerLocked(trackFmt);
            OH_AVFormat_Destroy(trackFmt);
          } else {
            self->StartMuxerWithFallbackLocked(isCodecData ? buffer : nullptr, attr);
          }
        }
        if (self->muxerStarted && !isCodecData && attr.size > 0 && self->trackIndex >= 0) {
          OH_AVErrCode writeRes = OH_AVMuxer_WriteSampleBuffer(
              self->muxer, static_cast<uint32_t>(self->trackIndex), buffer);
          if (writeRes != AV_ERR_OK) {
            OH_LOG_WARN(LOG_APP, "AVMuxer write sample failed: %{public}d", static_cast<int>(writeRes));
            self->failed = true;
          }
        }
      }
      if (isEos) {
        self->eosReceived = true;
      }
    }

    OH_AudioCodec_FreeOutputBuffer(codec, index);
    if (isEos) {
      self->eosCv.notify_all();
    }
  }

  void StartMuxerLocked(OH_AVFormat* trackFormat) {
    if (muxerStarted || !muxer || !trackFormat) return;
    OH_AVFormat_SetStringValue(trackFormat, OH_MD_KEY_CODEC_MIME, OH_AVCODEC_MIMETYPE_AUDIO_AAC);
    OH_AVFormat_SetIntValue(trackFormat, OH_MD_KEY_AUD_SAMPLE_RATE, sampleRate);
    OH_AVFormat_SetIntValue(trackFormat, OH_MD_KEY_AUD_CHANNEL_COUNT, 1);
    OH_AVFormat_SetIntValue(trackFormat, OH_MD_KEY_PROFILE, AAC_PROFILE_LC);
    int32_t track = -1;
    if (OH_AVMuxer_AddTrack(muxer, &track, trackFormat) != AV_ERR_OK || track < 0) {
      failed = true;
      return;
    }
    if (OH_AVMuxer_Start(muxer) != AV_ERR_OK) {
      failed = true;
      return;
    }
    trackIndex = track;
    muxerStarted = true;
  }

  void StartMuxerWithFallbackLocked(OH_AVBuffer* codecDataBuf, const OH_AVCodecBufferAttr& attr) {
    OH_AVFormat* fallback = OH_AVFormat_CreateAudioFormat(OH_AVCODEC_MIMETYPE_AUDIO_AAC, sampleRate, 1);
    if (!fallback) {
      failed = true;
      return;
    }
    OH_AVFormat_SetLongValue(fallback, OH_MD_KEY_BITRATE, bitRate);
    OH_AVFormat_SetIntValue(fallback, OH_MD_KEY_PROFILE, AAC_PROFILE_LC);
    if (codecDataBuf && attr.size > 0) {
      uint8_t* addr = OH_AVBuffer_GetAddr(codecDataBuf);
      if (addr) {
        OH_AVFormat_SetBuffer(fallback, OH_MD_KEY_CODEC_CONFIG, addr + attr.offset, attr.size);
      }
    } else if (sampleRate == 16000) {
      uint8_t asc[2] = {0x14, 0x08};
      OH_AVFormat_SetBuffer(fallback, OH_MD_KEY_CODEC_CONFIG, asc, sizeof(asc));
    }
    StartMuxerLocked(fallback);
    OH_AVFormat_Destroy(fallback);
  }

  bool PushFrame(const uint8_t* data, size_t size, bool eos) {
    InputSlot slot{};
    {
      std::unique_lock<std::mutex> lock(mutex);
      const bool ready = inputCv.wait_for(lock, std::chrono::milliseconds(500), [this]() {
        return closed || failed || !availableInputs.empty();
      });
      if (!ready || closed || failed || availableInputs.empty()) {
        return false;
      }
      slot = availableInputs.front();
      availableInputs.pop_front();
    }

    const int32_t capacity = OH_AVBuffer_GetCapacity(slot.buffer);
    uint8_t* dst = OH_AVBuffer_GetAddr(slot.buffer);
    if (!dst || capacity < static_cast<int32_t>(size)) {
      std::lock_guard<std::mutex> lock(mutex);
      failed = true;
      return false;
    }
    if (size > 0 && data != nullptr) {
      std::memcpy(dst, data, size);
    }

    OH_AVCodecBufferAttr attr{};
    attr.offset = 0;
    attr.size = static_cast<int32_t>(size);
    attr.pts = (totalSamplesSubmitted * 1000000LL) / sampleRate;
    attr.flags = eos ? AVCODEC_BUFFER_FLAGS_EOS : AVCODEC_BUFFER_FLAGS_NONE;
    if (size > 0) {
      totalSamplesSubmitted += static_cast<int64_t>(size / 2);
    }

    if (OH_AVBuffer_SetBufferAttr(slot.buffer, &attr) != AV_ERR_OK) {
      std::lock_guard<std::mutex> lock(mutex);
      failed = true;
      return false;
    }
    if (OH_AudioCodec_PushInputBuffer(codec, slot.index) != AV_ERR_OK) {
      std::lock_guard<std::mutex> lock(mutex);
      failed = true;
      return false;
    }
    return true;
  }

  void DestroyResources() {
    {
      std::lock_guard<std::mutex> lock(mutex);
      closed = true;
      availableInputs.clear();
    }
    inputCv.notify_all();
    eosCv.notify_all();

    if (codec) {
      OH_AudioCodec_Stop(codec);
      OH_AudioCodec_Destroy(codec);
      codec = nullptr;
    }
    if (muxer) {
      if (muxerStarted) {
        OH_AVMuxer_Stop(muxer);
      }
      OH_AVMuxer_Destroy(muxer);
      muxer = nullptr;
    }
    muxerStarted = false;
    trackIndex = -1;
    opened = false;
    pendingPcm.clear();
  }
};

OhAacM4aRecorder::OhAacM4aRecorder() : impl_(new Impl()) {}

OhAacM4aRecorder::~OhAacM4aRecorder() {
  Abort();
  delete impl_;
  impl_ = nullptr;
}

bool OhAacM4aRecorder::Open(int32_t fd, int32_t sampleRate, int32_t bitRate) {
  if (fd < 0 || sampleRate <= 0 || bitRate <= 0) return false;
  Abort();

  impl_->sampleRate = sampleRate;
  impl_->bitRate = bitRate;
  impl_->closed = false;
  impl_->failed = false;
  impl_->eosReceived = false;
  impl_->muxerStarted = false;
  impl_->trackIndex = -1;
  impl_->totalSamplesSubmitted = 0;
  impl_->pendingPcm.clear();
  impl_->pendingPcm.reserve(kAacFrameBytes * 2);

  impl_->muxer = OH_AVMuxer_Create(fd, AV_OUTPUT_FORMAT_M4A);
  if (!impl_->muxer) {
    OH_LOG_WARN(LOG_APP, "Failed to create OH_AVMuxer for M4A");
    impl_->DestroyResources();
    return false;
  }

  impl_->codec = OH_AudioCodec_CreateByMime(OH_AVCODEC_MIMETYPE_AUDIO_AAC, true);
  if (!impl_->codec) {
    OH_LOG_WARN(LOG_APP, "Failed to create AAC OH_AudioCodec");
    impl_->DestroyResources();
    return false;
  }

  OH_AVCodecCallback callback{
      &Impl::OnError,
      &Impl::OnStreamChanged,
      &Impl::OnNeedInputBuffer,
      &Impl::OnNewOutputBuffer,
  };
  if (OH_AudioCodec_RegisterCallback(impl_->codec, callback, impl_) != AV_ERR_OK) {
    impl_->DestroyResources();
    return false;
  }

  OH_AVFormat* format = OH_AVFormat_Create();
  if (!format) {
    impl_->DestroyResources();
    return false;
  }
  OH_AVFormat_SetIntValue(format, OH_MD_KEY_AUD_CHANNEL_COUNT, 1);
  OH_AVFormat_SetIntValue(format, OH_MD_KEY_AUD_SAMPLE_RATE, sampleRate);
  OH_AVFormat_SetLongValue(format, OH_MD_KEY_BITRATE, bitRate);
  OH_AVFormat_SetIntValue(format, OH_MD_KEY_AUDIO_SAMPLE_FORMAT, SAMPLE_S16LE);
  OH_AVFormat_SetIntValue(format, OH_MD_KEY_PROFILE, AAC_PROFILE_LC);
  OH_AVFormat_SetIntValue(format, OH_MD_KEY_AAC_IS_ADTS, 0);

  const OH_AVErrCode configRes = OH_AudioCodec_Configure(impl_->codec, format);
  OH_AVFormat_Destroy(format);
  if (configRes != AV_ERR_OK) {
    OH_LOG_WARN(LOG_APP, "Failed to configure AAC encoder: %{public}d", static_cast<int>(configRes));
    impl_->DestroyResources();
    return false;
  }

  if (OH_AudioCodec_Prepare(impl_->codec) != AV_ERR_OK ||
      OH_AudioCodec_Start(impl_->codec) != AV_ERR_OK) {
    OH_LOG_WARN(LOG_APP, "Failed to start AAC encoder");
    impl_->DestroyResources();
    return false;
  }

  impl_->opened = true;
  return true;
}

bool OhAacM4aRecorder::Feed(const uint8_t* pcmBytes, size_t byteLength) {
  if (!impl_->opened || impl_->closed || impl_->failed) return false;
  if (!pcmBytes || byteLength == 0) return true;

  const size_t aligned = byteLength - (byteLength % 2);
  if (aligned == 0) return true;
  impl_->pendingPcm.insert(impl_->pendingPcm.end(), pcmBytes, pcmBytes + aligned);

  size_t consumed = 0;
  while (impl_->pendingPcm.size() - consumed >= kAacFrameBytes) {
    if (!impl_->PushFrame(impl_->pendingPcm.data() + consumed, kAacFrameBytes, false)) {
      return false;
    }
    consumed += kAacFrameBytes;
  }
  if (consumed > 0) {
    impl_->pendingPcm.erase(impl_->pendingPcm.begin(), impl_->pendingPcm.begin() + static_cast<std::ptrdiff_t>(consumed));
  }
  return !impl_->failed;
}

bool OhAacM4aRecorder::Finish() {
  if (!impl_->opened) return false;
  bool ok = !impl_->failed;
  if (ok && !impl_->pendingPcm.empty()) {
    impl_->pendingPcm.resize(kAacFrameBytes, 0);
    ok = impl_->PushFrame(impl_->pendingPcm.data(), kAacFrameBytes, false);
    impl_->pendingPcm.clear();
  }
  if (ok) {
    ok = impl_->PushFrame(nullptr, 0, true);
  }
  if (ok) {
    std::unique_lock<std::mutex> lock(impl_->mutex);
    impl_->eosCv.wait_for(lock, std::chrono::milliseconds(2500), [this]() {
      return impl_->eosReceived || impl_->failed || impl_->closed;
    });
    ok = !impl_->failed && impl_->muxerStarted;
  }
  impl_->DestroyResources();
  return ok;
}

void OhAacM4aRecorder::Abort() {
  if (impl_) {
    impl_->DestroyResources();
  }
}

}  // namespace xopc
