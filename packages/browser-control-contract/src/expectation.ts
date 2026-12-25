import type { BrowserActionInput, BrowserControlResult, BrowserExpectation, BrowserObservation } from './index.js';

export function verifyBrowserResult(input: BrowserActionInput, result: BrowserControlResult): BrowserControlResult {
  if (!result.ok || !('expect' in input) || !input.expect) return result;
  const observation = result.receipt.observation;
  const message = observation
    ? verifyBrowserExpectation(input.expect, observation)
    : 'No observation was available to verify the expected result.';
  return message ? { ok: false, error: { code: 'EXPECTATION_FAILED', message, observation } } : result;
}

export function verifyBrowserExpectation(
  expectation: BrowserExpectation | undefined,
  observation: BrowserObservation,
): string | null {
  if (!expectation) return null;
  if (expectation.urlIncludes && !observation.url.includes(expectation.urlIncludes)) {
    return `URL does not include ${JSON.stringify(expectation.urlIncludes)}`;
  }
  if (expectation.titleIncludes && !observation.title.includes(expectation.titleIncludes)) {
    return `Title does not include ${JSON.stringify(expectation.titleIncludes)}`;
  }
  if (expectation.textIncludes) {
    const nodeText = observation.nodes.map((node) => `${node.name}\n${node.value ?? ''}\n${node.description ?? ''}`).join('\n');
    const combined = observation.textExcerpt ? `${nodeText}\n${observation.textExcerpt}` : nodeText;
    if (!combined.includes(expectation.textIncludes)) {
      return `Page does not include ${JSON.stringify(expectation.textIncludes)}`;
    }
  }
  if (expectation.ref && expectation.state) {
    const ref = expectation.ref;
    const alias = /^e[0-9]+$/.test(ref) ? 'xopc-' + ref : ref;
    const present = observation.nodes.some(node => node.ref === ref || node.ref === alias);
    if (expectation.state === 'visible' && !present) return `Target ${expectation.ref} is not visible`;
    if (expectation.state === 'hidden' && present) return `Target ${expectation.ref} is still visible`;
  }
  return null;
}
