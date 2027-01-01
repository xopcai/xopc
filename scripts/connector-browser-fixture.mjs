import { registerHooks } from 'node:module';
import { existsSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';

// Loaded only in the isolated test Gateway. Replace the vendor SDK at its import boundary.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@composio/core') return { shortCircuit: true, url: import.meta.url };
    return next(specifier, context);
  },
});
const root = process.env.XOPC_STATE_DIR;
const active = () => existsSync(join(root, 'approved'));
const id = 'ca_fixture';
const toolkit=process.env.XOPC_TEST_TOOLKIT ?? 'gmail';
const actions={gmail:'GMAIL_FETCH_EMAILS',googlecalendar:'GOOGLECALENDAR_FIND_EVENT',googledrive:'GOOGLEDRIVE_FIND_FILE',slack:'SLACK_SEARCH_MESSAGES'};
const action=actions[toolkit];
const schema={type:'object',properties:{query:{type:'string'},max_results:{type:'number'},q:{type:'string'},pageSize:{type:'integer'},count:{type:'integer'}}};
export class Composio {
  authConfigs = { list: async () => ({ items: [] }) };
  toolkits = { get: async () => ({ composioManagedAuthSchemes: ['OAUTH2'] }) };
  connectedAccounts = {
    list: async () => ({
      items: active()
        ? [{ id, toolkit: { slug: toolkit }, status: 'ACTIVE', connectionData: { email: 'fixture@example.invalid' } }]
        : [],
    }),
  };
  sessions = {
    create: async () => ({
      sessionId: 'fixture',
      authorize: async () => ({ id, status: 'INITIATED', redirectUrl: process.env.XOPC_TEST_OAUTH }),
      search: async () => ({
        toolSchemas:
          process.env.XOPC_TEST_MISSING_TOOLS === '1' && active() && !existsSync(join(root, 'tools-ready'))
            ? {}
            : {
                [action]: {description:action,inputSchema:schema},
                ...(toolkit==='googledrive'?{GOOGLEDRIVE_GET_FILE_METADATA:{inputSchema:schema}}:{}),
              },
      }),
      execute: async (slug, args, options) => {
        appendFileSync(join(root, 'reads'), JSON.stringify({ slug, args, options }) + '\n');
        if (toolkit === 'slack' && slug === 'SLACK_TEST_AUTH' && active() && options?.account === id) {
          return { successful: true, data: { ok: true, user_id: 'U_fixture', team_id: 'T_fixture' } };
        }
        if (!active() || options?.account !== id || slug !== action) throw Error('Unexpected read');
        const limit = args.max_results ?? args.pageSize ?? args.count;
        const ids = limit === 1 ? ['demo-417'] : limit === 2 ? ['demo-509', 'demo-510'] : ['demo-815', 'demo-216', 'demo-392'];
        const marker='PRIVATE_BODY_MARKER';
        if(toolkit==='googlecalendar')return {successful:true,data:{items:ids.map(id=>({id,description:marker,attendees:[{email:marker}],conferenceData:{entryPoints:[marker]}}))}};
        if(toolkit==='googledrive')return {successful:true,data:{files:ids.map(id=>({id,description:marker,permissions:[{emailAddress:marker}],thumbnailLink:marker}))}};
        if(toolkit==='slack')return {successful:true,data:{messages:{matches:ids.map(ts=>({ts,text:marker,blocks:[marker],previous:{text:marker}}))}}};
        return {
          successful: true,
          data: {
            messages: (args.query === 'has:attachment' ? ['demo-417'] : ['demo-815', 'demo-216', 'demo-392']).map(
              (subject) => ({ subject, messageText: 'PRIVATE_BODY_MARKER', preview: { body: 'PRIVATE_PREVIEW_MARKER' },
                payload: { parts: [{ body: { data: 'PRIVATE_MIME_MARKER' } }] } }),
            ),
          },
        };
      },
    }),
  };
}
