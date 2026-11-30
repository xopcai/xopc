// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clampFloatingPosition } from '@/features/chat/composer/use-composer-safe-floating-layout';
import { RecordingFloatingPanel } from '../recording-floating-panel';
let root: ReturnType<typeof createRoot>; let container: HTMLDivElement;
function Fixture() {
  const [compact,setCompact] = useState(false);
  return <RecordingFloatingPanel compact={compact} onCompactChange={setCompact} title="42:18" subtitle="录音中" language="zh" compactActions={<button>暂停</button>}><p>{compact ? '已保存至 42:15' : '声音输入'}</p></RecordingFloatingPanel>;
}
beforeEach(async () => {
  Object.assign(globalThis,{ IS_REACT_ACT_ENVIRONMENT: true }); sessionStorage.clear();
  Object.defineProperty(window,'innerWidth',{ value: 1200,writable: true }); Object.defineProperty(window,'innerHeight',{ value: 800,writable: true });
  vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(function(this: HTMLElement) {
    const left = this.style.left ? Number.parseFloat(this.style.left) : 788;
    const top = this.style.top ? Number.parseFloat(this.style.top) : 488;
    const width = this.style.width ? Number.parseFloat(this.style.width) : 400;
    const height = this.style.height ? Number.parseFloat(this.style.height) : 300;
    return { x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON: () => ({}) };
  });
  HTMLElement.prototype.setPointerCapture = vi.fn(); HTMLElement.prototype.hasPointerCapture = () => true; HTMLElement.prototype.releasePointerCapture = vi.fn();
  container = document.createElement('div'); document.body.append(container); root = createRoot(container); await act(async () => root.render(<Fixture />));
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); });
const button = (name: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!;
const pointer = (element: Element,type: string,x: number,y: number) => {
  const event = new Event(type,{ bubbles: true }); Object.assign(event,{ pointerId: 1,isPrimary: true,button: 0,clientX: x,clientY: y }); element.dispatchEvent(event);
};
it('minimizes without closing, preserves essential actions and expands in place', async () => {
  await act(async () => button('缩小录音窗').click());
  expect(container.querySelector('aside')!.dataset.recordingWindow).toBe('compact'); expect(container.textContent).toContain('暂停');
  expect(container.textContent).toContain('已保存至'); await act(async () => button('展开录音窗').click()); expect(container.textContent).toContain('声音输入');
});
it('drags from the handle or header area, clamps to screen edges and does not open the position menu after a handle drag', async () => {
  const handle = button('移动录音窗');
  await act(async () => { pointer(handle,'pointerdown',800,500); pointer(handle,'pointermove',-1000,-1000); pointer(handle,'pointerup',-1000,-1000); handle.click(); });
  expect(container.querySelector('aside')!.style.left).toBe('12px'); expect(container.querySelector('aside')!.style.top).toBe('12px');
  expect(container.querySelector('[aria-label="选择浮窗位置"]')).toBeNull();

  const header = container.querySelector('header')!;
  const titleEl = [...header.querySelectorAll('div')].find(el => el.textContent === '42:18')!;
  await act(async () => { pointer(titleEl,'pointerdown',12,12); pointer(titleEl,'pointermove',3000,2000); pointer(titleEl,'pointerup',3000,2000); });
  expect(container.querySelector('aside')!.style.left).toBe('788px'); expect(container.querySelector('aside')!.style.top).toBe('488px');

  await act(async () => handle.click());
  expect(container.querySelector('[aria-label="选择浮窗位置"]')).not.toBeNull();

  await act(async () => { pointer(header,'pointerdown',800,500); pointer(header,'pointermove',700,400); pointer(header,'pointerup',700,400); });
  expect(container.querySelector('aside')!.style.left).toBe('688px'); expect(container.querySelector('aside')!.style.top).toBe('388px');
  expect(container.querySelector('[aria-label="选择浮窗位置"]')).toBeNull();
});
it('does not start dragging from non-handle header buttons or body content', async () => {
  const aside = container.querySelector('aside')!;
  const initialLeft = aside.style.left; const initialTop = aside.style.top;
  const minimize = button('缩小录音窗');
  await act(async () => { pointer(minimize,'pointerdown',800,500); pointer(minimize,'pointermove',400,200); pointer(minimize,'pointerup',400,200); });
  expect(aside.style.left).toBe(initialLeft); expect(aside.style.top).toBe(initialTop);

  await act(async () => minimize.click());
  const pauseBtn = [...container.querySelectorAll('button')].find(b => b.textContent === '暂停')!;
  await act(async () => { pointer(pauseBtn,'pointerdown',800,500); pointer(pauseBtn,'pointermove',400,200); pointer(pauseBtn,'pointerup',400,200); });
  expect(aside.style.left).toBe(initialLeft); expect(aside.style.top).toBe(initialTop);

  const bodyText = container.querySelector('p')!;
  await act(async () => { pointer(bodyText,'pointerdown',800,500); pointer(bodyText,'pointermove',400,200); pointer(bodyText,'pointerup',400,200); });
  expect(aside.style.left).toBe(initialLeft); expect(aside.style.top).toBe(initialTop);
  expect(sessionStorage.getItem('xopc:recording-window-position:v1')).toBeNull();
});
it('provides tap and keyboard alternatives and reclamps after a viewport shrink', async () => {
  const handle = button('移动录音窗'); await act(async () => handle.click());
  await act(async () => [...container.querySelectorAll('button')].find(b => b.textContent === '左上角')!.click());
  await act(async () => handle.dispatchEvent(new KeyboardEvent('keydown',{ key: 'ArrowRight',bubbles: true })));
  expect(container.querySelector('aside')!.style.left).toBe('28px');
  await act(async () => handle.dispatchEvent(new KeyboardEvent('keydown',{ key: 'Home',bubbles: true })));
  await act(async () => { window.innerWidth = 430; window.innerHeight = 360; window.dispatchEvent(new Event('resize')); });
  expect(container.querySelector('aside')!.style.left).toBe('18px'); expect(container.querySelector('aside')!.style.top).toBe('48px');
});
it('keeps even oversized panels inside the visible origin', () => {
  expect(clampFloatingPosition({ x: -50,y: 5000 }, { width: 2000, height: 1200 },
    { left: 12, top: 12, right: 1188, bottom: 788 })).toEqual({ x: 12,y: 12 });
});

it('keeps the recording window above the composer when using a bottom position', async () => {
  const composer = document.createElement('div');
  composer.dataset.chatComposerFrame = '';
  composer.style.top = '600px';
  await act(async () => container.append(composer));
  const handle = button('移动录音窗');
  await act(async () => handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })));
  expect(container.querySelector('aside')!.style.left).toBe('788px');
  expect(container.querySelector('aside')!.style.top).toBe('288px');
});

it('clears the mobile primary bottom navigation bar on mobile viewports', async () => {
  const mobileNav = document.createElement('nav');
  mobileNav.dataset.mobilePrimaryNav = '';
  mobileNav.style.top = '640px';
  await act(async () => container.append(mobileNav));
  const handle = button('移动录音窗');
  await act(async () => handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })));
  expect(container.querySelector('aside')!.style.top).toBe('328px');
});

it('stays below the top app header chrome when dragged upward or positioned to top corners', async () => {
  const appHeader = document.createElement('header');
  appHeader.dataset.appTopChrome = '';
  appHeader.style.left = '0px';
  appHeader.style.top = '0px';
  appHeader.style.width = '1200px';
  appHeader.style.height = '56px';
  await act(async () => container.append(appHeader));

  const header = container.querySelector('aside header')!;
  await act(async () => { pointer(header, 'pointerdown', 800, 500); pointer(header, 'pointermove', 800, -500); pointer(header, 'pointerup', 800, -500); });
  expect(container.querySelector('aside')!.style.top).toBe('68px');
  expect(container.querySelector('aside')!.className).toContain('[-webkit-app-region:no-drag]');

  const titlebar = document.createElement('header');
  titlebar.dataset.appTopChrome = '';
  titlebar.style.left = '0px';
  titlebar.style.top = '56px';
  titlebar.style.width = '1200px';
  titlebar.style.height = '36px';
  await act(async () => container.append(titlebar));

  const handle = button('移动录音窗');
  await act(async () => handle.click());
  await act(async () => [...container.querySelectorAll('button')].find(b => b.textContent === '左上角')!.click());
  expect(container.querySelector('aside')!.style.top).toBe('104px');
});
