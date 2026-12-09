package ai.xopc.mobile.playback

import ai.xopc.mobile.gateway.XopcLinkLoopback
import ai.xopc.mobile.gateway.withLoopbackNoProxy
import android.content.Context
import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import okhttp3.OkHttpClient

private val videoHttpClient = OkHttpClient.Builder()
  .withLoopbackNoProxy()
  .followRedirects(false)
  .followSslRedirects(false)
  .build()

@OptIn(UnstableApi::class)
internal fun createVideoPreviewPlayer(context: Context, source: Uri): ExoPlayer {
  val network = OkHttpDataSource.Factory(videoHttpClient)
    .setDefaultRequestProperties(XopcLinkLoopback.mediaHeaders(source.toString()))
  val dataSource = DefaultDataSource.Factory(context, network)
  return ExoPlayer.Builder(context)
    .setLoadControl(DefaultLoadControl.Builder().setBufferDurationsMs(10_000, 30_000, 350, 700).build())
    .build().apply {
      setMediaSource(ProgressiveMediaSource.Factory(dataSource).createMediaSource(MediaItem.fromUri(source)))
    }
}
