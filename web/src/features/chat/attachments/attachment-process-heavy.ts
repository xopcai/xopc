/**
 * Heavy parser (jszip for PPTX text extraction) — imported dynamically by document previews to keep the main bundle smaller.
 */

/** Bounds for PPTX text extraction (upload path) — avoids multi‑MB strings and long main-thread stalls. */
const PPTX_EXTRACT_MAX_SLIDES = 120;
const PPTX_EXTRACT_MAX_CHARS = 1_200_000;

function extractTextNodesFromSlideXml(slideXml: string): string[] {
  const out: string[] = [];
  try {
    if (typeof DOMParser === 'undefined') {
      const re = /<a:t[^>]*>([^<]*)<\/a:t>/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(slideXml)) !== null) {
        const t = m[1]?.trim();
        if (t) out.push(t);
      }
      return out;
    }
    const doc = new DOMParser().parseFromString(slideXml, 'text/xml');
    const parserErr = doc.querySelector('parsererror');
    if (parserErr) {
      return out;
    }
    const ns = 'http://schemas.openxmlformats.org/drawingml/2006/main';
    const primary = doc.getElementsByTagNameNS(ns, 't');
    if (primary.length > 0) {
      for (let i = 0; i < primary.length; i++) {
        const t = primary[i]?.textContent?.trim();
        if (t) out.push(t);
      }
      return out;
    }
    const anyT = doc.querySelectorAll('*|t');
    for (let i = 0; i < anyT.length; i++) {
      const t = anyT[i]?.textContent?.trim();
      if (t) out.push(t);
    }
  } catch {
    /* ignore */
  }
  return out;
}

export async function processPptx(
  arrayBuffer: ArrayBuffer,
  name: string,
): Promise<{ extractedText: string }> {
  const JSZip = (await import('jszip')).default;
  try {
    const zip = await JSZip.loadAsync(arrayBuffer);
    let extractedText = `<pptx filename="${name}">`;

    const slideFiles = Object.keys(zip.files)
      .filter((n) => n.match(/ppt\/slides\/slide\d+\.xml$/))
      .sort((a, b) => {
        const numA = Number.parseInt(a.match(/slide(\d+)\.xml$/)?.[1] || '0', 10);
        const numB = Number.parseInt(b.match(/slide(\d+)\.xml$/)?.[1] || '0', 10);
        return numA - numB;
      });

    const maxSlides = Math.min(slideFiles.length, PPTX_EXTRACT_MAX_SLIDES);
    if (slideFiles.length > PPTX_EXTRACT_MAX_SLIDES) {
      extractedText += `\n<!-- truncated: ${slideFiles.length} slides, processing first ${PPTX_EXTRACT_MAX_SLIDES} -->`;
    }

    const slideXmls = await Promise.all(
      slideFiles.slice(0, maxSlides).map(async (slidePath, i) => {
        const slideFile = zip.file(slidePath);
        if (!slideFile) return { i, slideXml: null as string | null };
        const slideXml = await slideFile.async('text');
        return { i, slideXml };
      }),
    );

    const processSlideAt = async (pos: number): Promise<void> => {
      if (pos >= slideXmls.length) return;
      if (extractedText.length >= PPTX_EXTRACT_MAX_CHARS) {
        extractedText += `\n<!-- extraction stopped: size limit ${PPTX_EXTRACT_MAX_CHARS} chars -->`;
        return;
      }

      const { i, slideXml } = slideXmls[pos];
      if (slideXml) {
        const slideTexts = extractTextNodesFromSlideXml(slideXml);

        if (slideTexts.length > 0) {
          extractedText += `\n<slide number="${i + 1}">`;
          const block = slideTexts.join('\n');
          const room = PPTX_EXTRACT_MAX_CHARS - extractedText.length - 32;
          extractedText +=
            room >= block.length ? `\n${block}` : `\n${block.slice(0, Math.max(0, room))}`;
          extractedText += '\n</slide>';
        }
      }

      if (pos % 4 === 3 && pos + 1 < slideXmls.length) {
        await new Promise<void>((r) => setTimeout(r, 0));
      }
      await processSlideAt(pos + 1);
    };

    await processSlideAt(0);

    extractedText += '\n</pptx>';
    return { extractedText };
  } catch (error) {
    throw new Error(`Failed to process PPTX: ${String(error)}`);
  }
}
