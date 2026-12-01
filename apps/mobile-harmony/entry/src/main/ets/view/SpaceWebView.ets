import { webview } from '@kit.ArkWeb';
import { sanitizeSpaceAssetPath, XopcSpaceCachedAsset } from '../common/spaceBundleCacheCore';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { buildSpaceBridgeBootstrapScript, XopcSpaceJsProxy } from '../service/spaceNativeBridge';

const SPACE_VIRTUAL_HOST_SUFFIX = '.space.xopc.invalid';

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
  @Param jsProxy: XopcSpaceJsProxy = new XopcSpaceJsProxy((_raw: string): void => {});
  @Param reloadToken: number = 0;
  @Event onControllerReady: (controller: webview.WebviewController) => void =
    (_controller: webview.WebviewController): void => {};
  @Local colors: XopcThemeColors = appThemeColors;
  @Local failed: boolean = false;
  private controller: webview.WebviewController = new webview.WebviewController();

  private injectBootstrap(): void {
    const script = buildSpaceBridgeBootstrapScript(this.surface, this.tabBarInsetVp, this.isDarkMode);
    this.controller.runJavaScript(script).catch((): void => {});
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
          const asset = this.assets.get(assetPath);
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
          response.setResponseCode(200);
          response.setReasonMessage('OK');
          response.setResponseMimeType(mimeParts[0].trim());
          response.setResponseEncoding('utf-8');
          response.setResponseData(asset.bytes.buffer.slice(asset.bytes.byteOffset, asset.bytes.byteOffset + asset.bytes.byteLength));
          response.setResponseIsReady(true);
          return response;
        })
        .onRenderExited((): void => {
          this.failed = true;
        })
    }
  }
}
