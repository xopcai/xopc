import { toneForSpaceSeed } from '../common/bottomTabLayoutEditor';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { cachedCapabilityIcon, fetchCapabilityIconDataUri, isGatewayCapabilityIconPath } from '../service/capabilityIcon';
import { gatewaySession } from '../service/gatewaySession';
import { xopcLinkTransport } from '../service/xopcLinkNative';

@ComponentV2
export struct XopcCapabilityLogo {
  @Param category: string = '';
  @Param iconUrl: string = '';
  @Param label: string = '';
  @Param extent: number = 48;
  @Param radius: number = -1;
  @Param symbol: Resource | null = null;
  @Param symbolSize: number = 0;
  @Local colors: XopcThemeColors = appThemeColors;
  @Local loaded: boolean = false;
  @Local fetchedSource: string = '';
  private fetchGeneration: number = 0;

  aboutToAppear(): void {
    this.syncGatewayIcon();
  }

  private syncGatewayIcon(): void {
    const generation = ++this.fetchGeneration;
    const url = this.iconUrl;
    if (!isGatewayCapabilityIconPath(url)) {
      this.fetchedSource = '';
      return;
    }
    let origin = '';
    try { origin = gatewaySession.activeOrigin(); }
    catch (_) { origin = ''; }
    if (!origin || !xopcLinkTransport.ownsProxyOrigin(origin)) {
      this.fetchedSource = '';
      return;
    }
    const cached = cachedCapabilityIcon(origin, url);
    if (cached) {
      this.fetchedSource = cached;
      return;
    }
    this.fetchedSource = '';
    void fetchCapabilityIconDataUri(url).then((dataUri: string): void => {
      if (generation === this.fetchGeneration && this.iconUrl === url && dataUri) {
        this.fetchedSource = dataUri;
      }
    });
  }

  @Computed get source(): string {
    const url = this.iconUrl;
    if (isGatewayCapabilityIconPath(url)) {
      try {
        const origin = gatewaySession.activeOrigin();
        if (xopcLinkTransport.ownsProxyOrigin(origin)) return this.fetchedSource;
        return origin + url;
      } catch (_) {
        return this.fetchedSource;
      }
    }
    if (url.length <= 2048 && /^https:\/\/[^\s/@?#\\]+(?:[/?#][^\s\\]*)?$/i.test(url)) return url;
    if (url.length <= 176000 && /^data:image\/(?:svg\+xml|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(url)) return url;
    return '';
  }

  @Monitor('iconUrl')
  reset(): void {
    this.loaded = false;
    this.syncGatewayIcon();
  }

  @Computed get initial(): string {
    const word = this.label.trim();
    const latin = word.match(/^[A-Za-z0-9]{1,2}/);
    return latin ? latin[0].toUpperCase() : Array.from(word)[0] ?? '';
  }

  private fallback(): Resource {
    if (this.symbol) return this.symbol;
    if (this.category === 'skills') return $r('sys.symbol.checkmark_circle');
    if (this.category === 'connections') return $r('sys.symbol.link');
    if (this.category === 'channels') return $r('sys.symbol.ellipsis_bubble');
    return $r('sys.symbol.square_grid_2x2');
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (!this.loaded) {
        if (this.initial) {
          Text(this.initial).fontSize(this.extent * 0.39).fontWeight(FontWeight.Medium).fontColor(this.colors.chat.action)
        } else {
          SymbolGlyph(this.fallback())
            .fontSize(this.symbolSize > 0 ? this.symbolSize : this.extent * 0.43)
            .fontColor([this.colors.chat.action])
        }
      }
      if (this.source) {
        Image(this.source).width(this.extent * 0.65).height(this.extent * 0.65).objectFit(ImageFit.Contain)
          .onComplete((event): void => { this.loaded = event?.loadingStatus === 1; })
          .onError((): void => { this.loaded = false; })
      }
    }.width(this.extent).height(this.extent).borderRadius(this.radius >= 0 ? this.radius : this.colors.corner(14))
      .clip(true)
      .backgroundColor(this.loaded ? (this.colors.light ? this.colors.grouped : $r('app.color.theme_default_grouped_light'))
        : this.colors.accentSoft)
      .accessibilityLevel('no-hide-descendants')
  }
}

@ComponentV2
export struct XopcSpaceAppIcon {
  @Param iconUrl: string = '';
  @Param icon: string = '';
  @Param label: string = '';
  @Param seed: string = '';
  @Param extent: number = 20;
  @Param radius: number = 6;
  @Local colors: XopcThemeColors = appThemeColors;
  @Local loaded: boolean = false;

  @Computed get source(): string {
    const url = this.iconUrl.trim();
    if (url.length <= 2048 && /^https:\/\/[^\s/@?#\\]+(?:[/?#][^\s\\]*)?$/i.test(url)) return url;
    if (url.length <= 176000 && /^data:image\/(?:svg\+xml|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(url)) return url;
    return '';
  }

  @Monitor('iconUrl')
  reset(): void { this.loaded = false; }

  @Computed get trimmedIcon(): string {
    return this.icon.trim();
  }

  @Computed get initial(): string {
    const word = this.label.trim();
    const first = Array.from(word)[0];
    return first ? first.toUpperCase() : 'A';
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (!this.loaded) {
        if (this.trimmedIcon.length > 0) {
          Text(this.trimmedIcon)
            .fontSize(this.extent * 0.54)
        } else {
          Text(this.initial)
            .fontSize(this.extent * 0.44)
            .fontWeight(FontWeight.Bold)
            .fontColor(this.colors.highlightFg(toneForSpaceSeed(this.seed || this.label)))
        }
      }
      if (this.source.length > 0) {
        Image(this.source)
          .width(this.extent)
          .height(this.extent)
          .borderRadius(this.radius)
          .objectFit(ImageFit.Cover)
          .onComplete((event): void => { this.loaded = event?.loadingStatus === 1; })
          .onError((): void => { this.loaded = false; })
      }
    }
    .width(this.extent)
    .height(this.extent)
    .borderRadius(this.radius)
    .clip(true)
    .backgroundColor(this.loaded ? Color.Transparent : this.colors.highlightBg(toneForSpaceSeed(this.seed || this.label)))
    .accessibilityLevel('no-hide-descendants')
  }
}
