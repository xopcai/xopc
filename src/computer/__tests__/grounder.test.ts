import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const completeMock = vi.fn();
const resolveModelMock = vi.fn();

vi.mock('../../providers/model-call.js', () => ({
  completeWithResolvedCredentials: (...args: unknown[]) => completeMock(...args),
}));

vi.mock('../../providers/index.js', () => ({
  resolveModel: (...args: unknown[]) => resolveModelMock(...args),
}));

import { locateVisualElement } from '../grounder.js';

function textReply(payload: Record<string, unknown>) {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
}

async function makeQuadrantPng(width: number, height: number): Promise<Uint8Array> {
  const halfW = Math.floor(width / 2);
  const halfH = Math.floor(height / 2);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect x="0" y="0" width="${halfW}" height="${halfH}" fill="#141e30" />
    <rect x="${halfW}" y="0" width="${width - halfW}" height="${halfH}" fill="#14301e" />
    <rect x="0" y="${halfH}" width="${halfW}" height="${height - halfH}" fill="#2a1430" />
    <rect x="${halfW}" y="${halfH}" width="${width - halfW}" height="${height - halfH}" fill="#e63020" />
  </svg>`;
  const buf = await sharp(Buffer.from(svg)).png().toBuffer();
  return new Uint8Array(buf);
}

describe('locateVisualElement 4K quadrant tiled fallback', () => {
  beforeEach(() => {
    completeMock.mockReset();
    resolveModelMock.mockReset();
    resolveModelMock.mockReturnValue({
      id: 'gui-grounder',
      provider: 'custom',
      api: 'openai-completions',
      baseUrl: 'https://grounder.test/v1',
      reasoning: true,
      input: ['text', 'image'],
    });
  });

  it('falls back to 2x2 overlapping quadrant tiles on >2000px frames when Stage 1 misses, then refines on a 768px crop', async () => {
    const image = await makeQuadrantPng(2400, 1600);
    // Call 1: Stage 1 full-frame miss
    // Calls 2..5: 4 quadrant tiles in parallel (bottom-right red quadrant hits with highest confidence)
    // Call 6: Stage 2 768x768 crop refinement
    completeMock.mockImplementation(async (_model: unknown, context: { messages: Array<{ content: Array<{ type: string; data?: string; text?: string }> }> }) => {
      const parts = context.messages[0]?.content ?? [];
      const text = parts.find(p => p.type === 'text')?.text ?? '';
      if (text.includes('2400x1600')) {
        return textReply({ found: false });
      }
      if (text.includes('1:1 native-scale screenshot crop')) {
        return textReply({ found: true, x: 384, y: 384, confidence: 0.96 });
      }
      const imgData = parts.find(p => p.type === 'image')?.data;
      const stats = await sharp(Buffer.from(imgData ?? '', 'base64')).stats();
      const redMean = stats.channels[0]?.mean ?? 0;
      const greenMean = stats.channels[1]?.mean ?? 0;
      // Bottom-right tile is predominantly red (#e63020)
      if (redMean > 150) {
        return textReply({ found: true, x: 500, y: 400, confidence: 0.92 });
      }
      // Top-right tile has a lower-confidence distraction
      if (greenMean > 40 && redMean < 60) {
        return textReply({ found: true, x: 400, y: 200, confidence: 0.6 });
      }
      return textReply({ found: false });
    });

    const result = await locateVisualElement({
      description: 'Export CSV icon',
      image,
      mimeType: 'image/png',
      width: 2400,
      height: 1600,
      groundingModelRef: 'deepseek/deepseek-flash',
    });

    // Bottom-right tile starts at left = 1200 - round(2400*0.05) = 1080, top = 800 - round(1600*0.05) = 720
    // Tile hit: (1080 + 500, 720 + 400) = (1580, 1120)
    // Crop: left = 1580 - 384 = 1196, top = 1120 - 384 = 736 -> refined (384, 384) -> (1580, 1120)
    expect(completeMock).toHaveBeenCalledTimes(6);
    expect(result).toEqual({
      status: 'grounded',
      point: { x: 1580, y: 1120 },
      confidence: 0.96,
      modelRef: 'deepseek/deepseek-flash',
      coordinateSpace: 'window_pixels',
    });
    // Stage 2 passes reasoning: 'low' while Stage 1 and quadrant tiles stay fast without reasoning
    expect(completeMock.mock.calls[0]?.[2]).not.toHaveProperty('reasoning');
    expect(completeMock.mock.calls[4]?.[2]).not.toHaveProperty('reasoning');
    expect(completeMock.mock.calls[5]?.[2]).toMatchObject({ reasoning: 'low', maxTokens: 2048 });
  });

  it('triggers quadrant fallback when Stage 1 returns low confidence (< 0.65) on >2000px frames', async () => {
    const image = await makeQuadrantPng(2200, 1400);
    completeMock.mockImplementation(async (_model: unknown, context: { messages: Array<{ content: Array<{ type: string; data?: string; text?: string }> }> }) => {
      const parts = context.messages[0]?.content ?? [];
      const text = parts.find(p => p.type === 'text')?.text ?? '';
      if (text.includes('2200x1400')) {
        return textReply({ found: true, x: 100, y: 100, confidence: 0.4 });
      }
      if (text.includes('1:1 native-scale screenshot crop')) {
        return textReply({ found: true, x: 305, y: 255, confidence: 0.93 });
      }
      const imgData = parts.find(p => p.type === 'image')?.data;
      const stats = await sharp(Buffer.from(imgData ?? '', 'base64')).stats();
      const redMean = stats.channels[0]?.mean ?? 0;
      const blueMean = stats.channels[2]?.mean ?? 0;
      // Top-left tile is dark blue (#141e30): low red, blue > green
      if (redMean < 45 && blueMean > 42 && (stats.channels[1]?.mean ?? 0) < 42) {
        return textReply({ found: true, x: 300, y: 250, confidence: 0.88 });
      }
      return textReply({ found: false });
    });

    const result = await locateVisualElement({
      description: 'Filter button',
      image,
      mimeType: 'image/png',
      width: 2200,
      height: 1400,
      groundingModelRef: 'deepseek/deepseek-flash',
    });

    // Top-left tile starts at (0, 0), tile hit = (300, 250), crop left = max(0, 300 - 384) = 0, top = 0
    // Refined point = (0 + 305, 0 + 255) = (305, 255)
    expect(completeMock).toHaveBeenCalledTimes(6);
    expect(result).toEqual({
      status: 'grounded',
      point: { x: 305, y: 255 },
      confidence: 0.93,
      modelRef: 'deepseek/deepseek-flash',
      coordinateSpace: 'window_pixels',
    });
  });

  it('skips quadrant tiles on frames <=2000px when Stage 1 succeeds', async () => {
    const image = await makeQuadrantPng(1600, 1000);
    completeMock
      .mockResolvedValueOnce(textReply({ found: true, x: 800, y: 500, confidence: 0.5 }))
      .mockResolvedValueOnce(textReply({ found: true, x: 390, y: 380, confidence: 0.91 }));

    const result = await locateVisualElement({
      description: 'Save button',
      image,
      mimeType: 'image/png',
      width: 1600,
      height: 1000,
      groundingModelRef: 'deepseek/deepseek-flash',
    });

    expect(completeMock).toHaveBeenCalledTimes(2);
    expect(result).toEqual({
      status: 'grounded',
      point: { x: 806, y: 496 },
      confidence: 0.91,
      modelRef: 'deepseek/deepseek-flash',
      coordinateSpace: 'window_pixels',
    });
  });

  it('uses native 0..1000 normalized coordinates for DeepSeek grounding models across full-frame and crop passes', async () => {
    resolveModelMock.mockReturnValue({
      id: 'deepseek-flash',
      provider: 'deepseek',
      api: 'openai-completions',
      baseUrl: 'https://api.deepseek.com',
      reasoning: true,
      input: ['text', 'image'],
    });
    const image = await makeQuadrantPng(2560, 1600);
    // Stage 1: normalized (600, 200) -> (1536, 320), confidence 0.9
    // Stage 2: 768x768 crop centered at (1536, 320) -> left = 1152, top = 0; normalized (500, 417) -> (384, 320) -> (1536, 320)
    completeMock
      .mockResolvedValueOnce(textReply({ found: true, x: 600, y: 200, confidence: 0.9 }))
      .mockResolvedValueOnce(textReply({ found: true, x: 500, y: 417, confidence: 0.95 }));

    const result = await locateVisualElement({
      description: 'Open paper',
      image,
      mimeType: 'image/png',
      width: 2560,
      height: 1600,
      groundingModelRef: 'deepseek/deepseek-flash',
    });

    expect(completeMock).toHaveBeenCalledTimes(2);
    expect(completeMock.mock.calls[0]?.[1].messages[0].content[1].text).toContain('normalized 0..1000');
    expect(result).toEqual({
      status: 'grounded',
      point: { x: 1536, y: 320 },
      confidence: 0.95,
      modelRef: 'deepseek/deepseek-flash',
      coordinateSpace: 'window_pixels',
    });
  });

  it('scales DeepSeek normalized1000 integer (1, 1) near top-left rather than bottom-right and propagates abort signals', async () => {
    resolveModelMock.mockReturnValue({
      id: 'deepseek-flash',
      provider: 'deepseek',
      api: 'openai-completions',
      baseUrl: 'https://api.deepseek.com',
      reasoning: false,
      input: ['text', 'image'],
    });
    const smallImage = await makeQuadrantPng(1000, 800);
    completeMock.mockResolvedValueOnce(textReply({ found: true, x: 1, y: 1, confidence: 0.9 }));

    const corner = await locateVisualElement({
      description: 'Apple menu icon',
      image: smallImage,
      mimeType: 'image/png',
      width: 1000,
      height: 800,
      groundingModelRef: 'deepseek/deepseek-flash',
    });
    expect(corner).toEqual({
      status: 'grounded',
      point: { x: 1, y: 1 },
      confidence: 0.9,
      modelRef: 'deepseek/deepseek-flash',
      coordinateSpace: 'window_pixels',
    });

    // Abort propagation during quadrant fallback
    const bigImage = await makeQuadrantPng(2400, 1600);
    const controller = new AbortController();
    completeMock.mockImplementationOnce(async () => {
      controller.abort(new Error('cancelled'));
      return textReply({ found: false });
    });
    await expect(locateVisualElement({
      description: 'Export icon',
      image: bigImage,
      mimeType: 'image/png',
      width: 2400,
      height: 1600,
      groundingModelRef: 'deepseek/deepseek-flash',
    }, controller.signal)).rejects.toThrow('cancelled');
  });
});
