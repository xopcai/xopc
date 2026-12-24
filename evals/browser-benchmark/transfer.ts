import type { LocalBenchmarkServer } from './local-apps.js';
import type { BrowserBenchmarkTask } from './types.js';

const lots = ['DP73', 'QM81', 'AA62', 'VN49', 'LX30'];

export function transferPage(path: string, partner?: string): string | undefined {
  if (partner) {
    if (path === '/dispatch') return `<title>Warehouse</title>
      <h1>Dispatch manifest</h1><table><tr><th>Order</th><th>Carrier</th></tr>
      <tr><td>U17</td><td>Juniper</td></tr><tr><td>U71</td><td>Cedar</td></tr>
      <tr><td>U19</td><td>Pine</td></tr></table><a href="${partner}/depots">Carrier directory</a>`;
    if (path === '/inspection') return `<title>Inspection</title><h1>Receiving log</h1>
      <ol>${lots.map((_, i) => `<li><a href="/lot/${i}">Shipment ${i + 1}</a></li>`).join('')}</ol>`;
    const lot = /^\/lot\/(\d)$/.exec(path);
    if (lot && lots[Number(lot[1])]) {
      const n = Number(lot[1]);
      return `<title>Shipment ${n + 1}</title><h1>Inspection notes</h1>
        <p>${'Packaging intact. Contents examined at receiving. '.repeat(n % 2 ? 50 : 6)}</p>
        <p>Release code ${lots[n]}</p>`;
    }
  } else {
    if (path === '/depots') return `<title>Transit registry</title><h1>Service depots</h1>
      <dl><dt>Cedar</dt><dd>South depot, gate G59</dd><dt>Pine</dt><dd>West depot, gate G51</dd>
      <dt>Juniper</dt><dd>North depot, gate G95</dd></dl>`;
    if (path === '/rotation') return `<title>Shift board</title><h1>Duty rota</h1>
      <p>Current lead <strong>Marin</strong></p><button onclick="document.querySelector('strong').textContent='Avery';this.disabled=true">Next shift</button>`;
  }
}

export function buildTransferTasks(server: LocalBenchmarkServer, local: BrowserBenchmarkTask[]): BrowserBenchmarkTask[] {
  const { baseUrl, crossOriginBaseUrl } = server;
  const cases = [
    ['dispatch', baseUrl + '/dispatch', 'Look up the gate for order U71 using the carrier directory. Return only the gate code.', 'G59'],
    ['inspection', baseUrl + '/inspection', 'Return the release codes for all five shipments in displayed order, separated by spaces, with no other text.', lots.join(' ')],
    ['rotation', crossOriginBaseUrl + '/rotation', 'Read the current lead, advance to the next shift once and check the new lead. Return only the two names in order separated by a space.', 'Marin Avery'],
  ] as const;
  const tasks: BrowserBenchmarkTask[] = cases.map(([id, startUrl, instruction, expected]) => ({
    id: 'transfer_' + id,
    family: 'webarena',
    tags: ['local-transfer'],
    startUrl,
    goal: `Open ${startUrl}. ${instruction}`,
    grade: ({ summary }) => ({
      passed: summary.trim().replace(/\s+/g, ' ') === expected,
      reason: 'Exact ordered answer after whitespace normalization',
    }),
  }));
  for (const id of ['e2e_extract_query_needle', 'e2e_p1_cross_origin_oopif_form', 'e2e_resume_same_tab_followup']) {
    const task = local.find(item => item.id === id);
    if (!task) throw new Error(`Missing transfer task ${id}`);
    tasks.push(task);
  }
  return tasks;
}
