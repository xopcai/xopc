package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.PairingQrScanner
import ai.xopc.mobile.theme.themedCorners
import android.content.ActivityNotFoundException
import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import java.nio.ByteBuffer
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun PairingQrScannerDialog(
  onDetected: (String) -> Unit,
  onClose: () -> Unit,
  onError: () -> Unit,
  allowImageImport: Boolean = true,
  decodeImageUri: suspend (Context, Uri) -> String? = { ctx, uri ->
    withContext(Dispatchers.IO) { PairingQrScanner.decode(ctx, uri) }
  },
  onPickImageOverride: (((Uri?) -> Unit) -> Unit)? = null,
) {
  val context = LocalContext.current
  val lifecycleOwner = LocalLifecycleOwner.current
  val scope = rememberCoroutineScope()
  val previewView = remember {
    PreviewView(context).apply {
      implementationMode = PreviewView.ImplementationMode.COMPATIBLE
      scaleType = PreviewView.ScaleType.FILL_CENTER
    }
  }
  val analysisExecutor = remember { Executors.newSingleThreadExecutor() }
  val mainExecutor = remember(context) { ContextCompat.getMainExecutor(context) }
  val delivered = remember { AtomicBoolean(false) }
  val imageDecodingRef = remember { AtomicBoolean(false) }
  var imageDecoding by remember { mutableStateOf(false) }
  var imageError by remember { mutableStateOf(false) }
  var cameraUnavailable by remember { mutableStateOf(false) }
  val latestOnDetected by rememberUpdatedState(onDetected)
  val latestOnError by rememberUpdatedState(onError)
  val latestDecodeImageUri by rememberUpdatedState(decodeImageUri)

  val handlePickedImage: (Uri?) -> Unit = { uri ->
    if (uri != null && !delivered.get() && !imageDecoding) {
      imageError = false
      imageDecoding = true
      imageDecodingRef.set(true)
      scope.launch {
        try {
          val decoded = try {
            latestDecodeImageUri(context, uri)
          } catch (cancelled: CancellationException) {
            throw cancelled
          } catch (_: Throwable) {
            null
          }
          if (!decoded.isNullOrBlank()) {
            if (delivered.compareAndSet(false, true)) {
              latestOnDetected(decoded)
            }
          } else {
            imageError = true
          }
        } finally {
          imageDecoding = false
          imageDecodingRef.set(false)
        }
      }
    }
  }
  val openDocumentImagePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
    handlePickedImage(uri)
  }
  val getContentImagePicker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
    handlePickedImage(uri)
  }
  val launchImagePicker: () -> Unit = {
    if (!imageDecoding && !delivered.get()) {
      imageError = false
      val override = onPickImageOverride
      if (override != null) {
        override(handlePickedImage)
      } else {
        try {
          openDocumentImagePicker.launch(arrayOf("image/*"))
        } catch (_: ActivityNotFoundException) {
          runCatching { getContentImagePicker.launch("image/*") }
            .onFailure { imageError = true }
        }
      }
    }
  }

  DisposableEffect(lifecycleOwner, previewView, allowImageImport) {
    val disposed = AtomicBoolean(false)
    var provider: ProcessCameraProvider? = null
    var preview: Preview? = null
    var analysis: ImageAnalysis? = null
    val providerFuture = ProcessCameraProvider.getInstance(context)
    providerFuture.addListener({
      if (disposed.get()) return@addListener
      runCatching {
        provider = providerFuture.get()
        preview = Preview.Builder().build().also { it.surfaceProvider = previewView.surfaceProvider }
        analysis = ImageAnalysis.Builder()
          .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)
          .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
          .build().also { useCase ->
            useCase.setAnalyzer(analysisExecutor) { image ->
              try {
                if (delivered.get() || imageDecodingRef.get()) return@setAnalyzer
                val value = rgbaBitmap(image)?.let { bitmap ->
                  try { PairingQrScanner.decode(bitmap) } finally { bitmap.recycle() }
                }
                if (!value.isNullOrBlank() && delivered.compareAndSet(false, true)) {
                  useCase.clearAnalyzer()
                  mainExecutor.execute { if (!disposed.get()) latestOnDetected(value) }
                }
              } finally {
                image.close()
              }
            }
          }
        val cameraSelector = if (provider?.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA) == true)
          CameraSelector.DEFAULT_BACK_CAMERA else CameraSelector.DEFAULT_FRONT_CAMERA
        provider?.unbindAll()
        provider?.bindToLifecycle(lifecycleOwner, cameraSelector, preview, analysis)
      }.onFailure {
        mainExecutor.execute {
          if (!disposed.get()) {
            if (allowImageImport) cameraUnavailable = true else latestOnError()
          }
        }
      }
    }, mainExecutor)

    onDispose {
      disposed.set(true)
      analysis?.clearAnalyzer()
      if (preview != null && analysis != null) runCatching { provider?.unbind(preview, analysis) }
      analysisExecutor.shutdownNow()
    }
  }

  Dialog(
    onDismissRequest = onClose,
    properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
  ) {
    Surface(modifier = Modifier.fillMaxSize().testTag("pairing-scanner"), color = Color.Black) {
      Box(modifier = Modifier.fillMaxSize()) {
        if (!cameraUnavailable) {
          AndroidView(factory = { previewView }, modifier = Modifier.fillMaxSize())
          Box(
            modifier = Modifier.size(260.dp).align(Alignment.Center)
              .border(3.dp, MaterialTheme.colorScheme.primary, themedCorners(24)),
          )
        } else {
          Text(
            text = stringResource(R.string.pairing_scanner_camera_unavailable),
            style = MaterialTheme.typography.bodyLarge,
            color = Color.White.copy(alpha = 0.86f),
            textAlign = TextAlign.Center,
            modifier = Modifier.align(Alignment.Center)
              .padding(horizontal = 32.dp)
              .testTag("pairing-scanner-camera-unavailable"),
          )
        }
        Column(
          modifier = Modifier.fillMaxWidth().align(Alignment.TopCenter)
            .background(Color.Black.copy(alpha = 0.62f))
            .statusBarsPadding()
            .padding(horizontal = 20.dp, vertical = 18.dp),
          verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
          Text(
            stringResource(R.string.pairing_scanner_title),
            style = MaterialTheme.typography.titleLarge,
            color = Color.White,
          )
          Text(
            stringResource(R.string.pairing_scanner_hint),
            style = MaterialTheme.typography.bodyMedium,
            color = Color.White.copy(alpha = 0.82f),
          )
        }
        Column(
          modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth(),
          horizontalAlignment = Alignment.CenterHorizontally,
        ) {
          if (imageDecoding) {
            Row(
              modifier = Modifier
                .padding(horizontal = 20.dp, vertical = 10.dp)
                .background(Color.Black.copy(alpha = 0.72f), themedCorners(16))
                .padding(horizontal = 16.dp, vertical = 10.dp)
                .testTag("pairing-scanner-image-decoding"),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
              CircularProgressIndicator(
                modifier = Modifier.size(16.dp),
                strokeWidth = 2.dp,
                color = Color.White,
              )
              Text(
                text = stringResource(R.string.pairing_scanner_image_decoding),
                style = MaterialTheme.typography.bodySmall,
                color = Color.White,
              )
            }
          } else if (imageError) {
            Text(
              text = stringResource(R.string.pairing_scanner_image_error),
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onErrorContainer,
              textAlign = TextAlign.Center,
              modifier = Modifier
                .padding(horizontal = 20.dp, vertical = 10.dp)
                .background(MaterialTheme.colorScheme.errorContainer, themedCorners(14))
                .padding(horizontal = 16.dp, vertical = 10.dp)
                .testTag("pairing-scanner-image-error"),
            )
          }
          if (allowImageImport) {
            Column(
              modifier = Modifier
                .padding(bottom = 18.dp)
                .clip(themedCorners(16))
                .clickable(enabled = !imageDecoding, role = Role.Button, onClick = launchImagePicker)
                .padding(horizontal = 16.dp, vertical = 8.dp)
                .alpha(if (imageDecoding) 0.5f else 1f)
                .testTag("pairing-scanner-pick-image"),
              horizontalAlignment = Alignment.CenterHorizontally,
              verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
              Box(
                modifier = Modifier
                  .size(48.dp)
                  .background(Color.Black.copy(alpha = 0.48f), CircleShape),
                contentAlignment = Alignment.Center,
              ) {
                Icon(
                  painterResource(R.drawable.action_photo),
                  contentDescription = null,
                  tint = Color.White,
                  modifier = Modifier.size(22.dp),
                )
              }
              Text(
                text = stringResource(R.string.pairing_scanner_pick_image),
                style = MaterialTheme.typography.labelMedium,
                color = Color.White.copy(alpha = 0.9f),
              )
            }
          }
          TextButton(
            onClick = onClose,
            modifier = Modifier
              .fillMaxWidth()
              .background(Color.Black.copy(alpha = 0.62f))
              .navigationBarsPadding()
              .height(56.dp)
              .testTag("pairing-scanner-close"),
          ) {
            Text(stringResource(R.string.assistant_close), color = Color.White)
          }
        }
      }
    }
  }
}

private fun rgbaBitmap(image: ImageProxy): Bitmap? {
  val plane = image.planes.firstOrNull() ?: return null
  return rgbaBitmap(plane.buffer, image.width, image.height, plane.pixelStride, plane.rowStride)
}

internal fun rgbaBitmap(buffer: ByteBuffer, width: Int, height: Int,
  pixelStride: Int, rowStride: Int): Bitmap? {
  if (width <= 0 || height <= 0 || pixelStride < 4 || rowStride < width * pixelStride ||
    buffer.limit() < (height - 1) * rowStride + (width - 1) * pixelStride + 4) return null
  val pixels = IntArray(width * height)
  for (y in 0 until height) {
    val row = y * rowStride
    for (x in 0 until width) {
      val offset = row + x * pixelStride
      val red = buffer.get(offset).toInt() and 0xff
      val green = buffer.get(offset + 1).toInt() and 0xff
      val blue = buffer.get(offset + 2).toInt() and 0xff
      val alpha = buffer.get(offset + 3).toInt() and 0xff
      pixels[y * width + x] = (alpha shl 24) or (red shl 16) or (green shl 8) or blue
    }
  }
  return Bitmap.createBitmap(pixels, width, height, Bitmap.Config.ARGB_8888)
}
