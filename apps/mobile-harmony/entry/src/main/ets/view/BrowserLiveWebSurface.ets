import { webview } from '@kit.ArkWeb';
import { hilog } from '@kit.PerformanceAnalysisKit';

export interface XopcLiveWebBridge {
  attachWebBridge(sender: (rawJson: string) => void): void;
  detachWebBridge(): void;
  handleWebMessage(rawJson: string): void;
}

@ComponentV2
export struct XopcBrowserLiveWebSurface {
  @Require @Param live: XopcLiveWebBridge;
  @Param allowTakeoverInput: boolean = false;
  private controller: webview.WebviewController = new webview.WebviewController();
  private hostPort?: webview.WebMessagePort;
  private pageAttached: boolean = false;

  private closePort(): void {
    const port = this.hostPort;
    this.hostPort = undefined;
    if (port) {
      try { port.postMessageEvent('{"type":"stop"}'); } catch (_) {}
      try { port.close(); } catch (_) {}
    }
  }

  private setupMessageChannel(): void {
    this.closePort();
    try {
      const ports: Array<webview.WebMessagePort> = this.controller.createWebMessagePorts();
      if (ports.length < 2) return;
      const localPort = ports[0];
      const remotePort = ports[1];
      this.hostPort = localPort;
      localPort.onMessageEvent((result: webview.WebMessage): void => {
        if (typeof result === 'string') {
          this.live.handleWebMessage(result);
        }
      });
      this.live.attachWebBridge((rawJson: string): void => {
        if (!this.hostPort) return;
        try {
          this.hostPort.postMessageEvent(rawJson);
        } catch (error) {
          hilog.warn(0x0000, 'XopcBrowserLive', 'WebMessagePort post failed: %{public}s', (error as Error).message ?? '');
        }
      });
      this.controller.postMessage('xopc-browser-preview', [remotePort], '*');
      this.pageAttached = true;
    } catch (error) {
      hilog.warn(0x0000, 'XopcBrowserLive', 'WebMessagePort init failed: %{public}s', (error as Error).message ?? '');
    }
  }

  aboutToDisappear(): void {
    this.pageAttached = false;
    this.closePort();
    this.live.detachWebBridge();
  }

  build() {
    Web({ src: $rawfile('managed-browser-rtc.html'), controller: this.controller })
      .width('100%')
      .height('100%')
      .backgroundColor(Color.Black)
      .javaScriptAccess(true)
      .mediaPlayGestureAccess(false)
      .domStorageAccess(false)
      .fileAccess(true)
      .mixedMode(MixedMode.None)
      .horizontalScrollBarAccess(false)
      .verticalScrollBarAccess(false)
      .hitTestBehavior(this.allowTakeoverInput ? HitTestMode.Default : HitTestMode.None)
      .onPageEnd((): void => {
        if (!this.pageAttached || !this.hostPort) {
          this.setupMessageChannel();
        }
      })
      .onLoadIntercept((event: OnLoadInterceptEvent): boolean => {
        const url = event.data.getRequestUrl();
        if (this.allowTakeoverInput && event.data.isMainFrame() && url !== 'about:blank') {
          return !/^(resource|file):\/\/[^?#]*\/managed-browser-rtc\.html$/.test(url);
        }
        return event.data.isMainFrame()
          && !!url
          && !url.includes('managed-browser-rtc.html')
          && url !== 'about:blank';
      })
  }
}
