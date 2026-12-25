import { webview } from '@kit.ArkWeb';
import { sanitizeSpaceAssetPath, utf8ToBytes, XopcSpaceCachedAsset } from '../common/spaceBundleCacheCore';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { buildSpaceBridgeBootstrapScript, XopcSpaceJsProxy } from '../service/spaceNativeBridge';

const SPACE_VIRTUAL_HOST_SUFFIX = '.space.xopc.invalid';

function decodeUtf8Bytes(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i + 1 < bytes.length) {
      const b1 = bytes[++i];
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 2 < bytes.length) {
      const b1 = bytes[++i];
      const b2 = bytes[++i];
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
    } else if ((b0 & 0xf8) === 0xf0 && i + 3 < bytes.length) {
      const b1 = bytes[++i];
      const b2 = bytes[++i];
      const b3 = bytes[++i];
      const cp = (((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f)) - 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return out;
}

function injectBootstrapIntoHtml(html: string, bootstrapScript: string): string {
  const tag = '<script>' + bootstrapScript + '</script>';
  const headIdx = html.search(/<head\b[^>]*>/i);
  if (headIdx >= 0) {
    const closeIdx = html.indexOf('>', headIdx);
    if (closeIdx >= 0) {
      return html.slice(0, closeIdx + 1) + tag + html.slice(closeIdx + 1);
    }
  }
  return tag + html;
}

function extractSpaceAssetPath(url: string, extensionId: string, releaseId: string): string | undefined {
  const expectedPrefix = 'https://' + extensionId + SPACE_VIRTUAL_HOST_SUFFIX + '/' + releaseId + '/';
  if (!url.startsWith(expectedPrefix)) return undefined;
  const remainder = url.slice(expectedPrefix.length);
  const cleanPart = remainder.split('?')[0].split('#')[0];
  return sanitizeSpaceAssetPath(cleanPart);
}

@ComponentV2
export struct XopcSpaceWebView {
  @Param entryUrl: string = '';
  @Param extensionId: string = '';
  @Param releaseId: string = '';
  @Param surface: string = 'fullscreen';
  @Param tabBarInsetVp: number = 0;
  @Param isDarkMode: boolean = false;
  @Param assets: Map<string, XopcSpaceCachedAsset> = new Map<string, XopcSpaceCachedAsset>();
  @Param readAsset: ((relativePath: string) => XopcSpaceCachedAsset | undefined) | undefined = undefined;
  @Param jsProxy: XopcSpaceJsProxy = new XopcSpaceJsProxy((_raw: string): void => {});
  @Param reloadToken: number = 0;
  @Param findInPage: string = '';
  @Event onControllerReady: (controller: webview.WebviewController) => void =
    (_controller: webview.WebviewController): void => {};
  @Local colors: XopcThemeColors = appThemeColors;
  @Local failed: boolean = false;
  private controller: webview.WebviewController = new webview.WebviewController();

  private injectBootstrap(): void {
    const script = buildSpaceBridgeBootstrapScript(this.surface, this.tabBarInsetVp, this.isDarkMode);
    this.controller.runJavaScript(script).catch((): void => {});
  }

  @Monitor('findInPage')
  private applyFind(): void {
    const query = this.findInPage.trim();
    try {
      if (query) this.controller.searchAllAsync(query);
      else this.controller.clearMatches();
    } catch (_) {}
  }

  @Monitor('reloadToken', 'entryUrl')
  private handleReload(): void {
    if (!this.entryUrl) return;
    this.failed = false;
    try {
      this.controller.loadUrl(this.entryUrl);
    } catch (_err) {}
  }

  build() {
    if (this.failed) {
      Column({ space: 10 }) {
        Text('应用视图渲染异常，请点击刷新重试。')
          .fontSize(14)
          .fontColor(this.colors.secondary)
      }
      .width('100%')
      .height('100%')
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
      .backgroundColor(this.colors.surface)
    } else {
      Web({ src: this.entryUrl, controller: this.controller })
        .width('100%')
        .height('100%')
        .backgroundColor(this.colors.surface)
        .javaScriptAccess(true)
        .domStorageAccess(false)
        .fileAccess(false)
        .mixedMode(MixedMode.None)
        .javaScriptProxy({
          object: this.jsProxy,
          name: 'XopcSpaceHostBridge',
          methodList: ['postMessage'],
          controller: this.controller,
        })
        .onControllerAttached((): void => {
          this.onControllerReady(this.controller);
        })
        .onPageBegin((): void => {
          this.injectBootstrap();
        })
        .onPageEnd((): void => {
          this.injectBootstrap();
          if (this.findInPage.trim()) this.applyFind();
        })
        .onLoadIntercept((event: OnLoadInterceptEvent): boolean => {
          const reqUrl = event.data.getRequestUrl();
          const expectedOrigin = 'https://' + this.extensionId + SPACE_VIRTUAL_HOST_SUFFIX + '/';
          return !reqUrl.startsWith(expectedOrigin);
        })
        .onInterceptRequest((event: OnInterceptRequestEvent): WebResourceResponse | null => {
          const reqUrl = event.request.getRequestUrl();
          const assetPath = extractSpaceAssetPath(reqUrl, this.extensionId, this.releaseId);
          const response = new WebResourceResponse();
          if (!assetPath) {
            response.setResponseCode(403);
            response.setReasonMessage('Forbidden');
            response.setResponseMimeType('text/plain');
            response.setResponseEncoding('utf-8');
            response.setResponseData('Forbidden');
            response.setResponseIsReady(true);
            return response;
          }
          const asset = this.readAsset ? this.readAsset(assetPath) : this.assets.get(assetPath);
          if (!asset) {
            response.setResponseCode(404);
            response.setReasonMessage('Not Found');
            response.setResponseMimeType('text/plain');
            response.setResponseEncoding('utf-8');
            response.setResponseData('Not Found');
            response.setResponseIsReady(true);
            return response;
          }
          const mimeParts = asset.mimeType.split(';');
          const mimeType = mimeParts[0].trim();
          let bodyBytes: Uint8Array = asset.bytes;
          if (mimeType === 'text/html') {
            const bootstrap = buildSpaceBridgeBootstrapScript(this.surface, this.tabBarInsetVp, this.isDarkMode);
            const html = injectBootstrapIntoHtml(decodeUtf8Bytes(asset.bytes), bootstrap);
            bodyBytes = utf8ToBytes(html);
          }
          response.setResponseHeader([
            { headerKey: 'Content-Type', headerValue: asset.mimeType },
            { headerKey: 'Access-Control-Allow-Origin', headerValue: '*' },
            { headerKey: 'Cache-Control', headerValue: 'no-store' },
          ]);
          response.setResponseCode(200);
          response.setReasonMessage('OK');
          response.setResponseMimeType(mimeType);
          response.setResponseEncoding('utf-8');
          response.setResponseData(bodyBytes.buffer.slice(bodyBytes.byteOffset, bodyBytes.byteOffset + bodyBytes.byteLength));
          response.setResponseIsReady(true);
          return response;
        })
        .onRenderExited((): void => {
          this.failed = true;
        })
    }
  }
}
