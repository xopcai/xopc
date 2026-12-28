import { mergeClientMetadataHeaders } from '../common/appInfo';
import { signedHttpRequest } from './requestProof';
import { BusinessError } from '@kit.BasicServicesKit';
import { http } from '@kit.NetworkKit';
import { secureOrigin } from '../common/protocol';
import { xopcLinkTransport } from './xopcLinkNative';

function resolveTransportOrigin(origin: string): string {
  if (xopcLinkTransport.ownsProxyOrigin(origin) && origin.startsWith('http://')) return origin;
  return secureOrigin(origin);
}

export function gatewayWebSocketOrigin(origin: string): string {
  return resolveTransportOrigin(origin).replace(/^http(s?):/, 'ws$1:');
}
const NETWORK_ERROR_CODES: number[] = [2300005, 2300006, 2300007, 2300016, 2300018, 2300028, 2300052, 2300055, 2300056];
const RESPONSE_TOO_LARGE_ERROR_CODE: number = 2300023;
const MAX_RESPONSE_BYTES: number = 16 * 1024 * 1024;

class XopcNetworkError extends Error {
  code: number;
  constructor(code: number) {
    super(code === 2300028 ? 'NETWORK_TIMEOUT' : 'NETWORK_UNREACHABLE');
    this.code = code;
  }
}

export class XopcHttpError extends Error {
  status: number;
  body: string;
  constructor(status: number, body: string = '') {
    super('HTTP_' + status);
    this.status = status;
    this.body = body;
  }
}

export interface XopcRawHttpResponse {
  status: number;
  body: string;
}

export async function rawHttpRequest(
  origin: string,
  path: string,
  method: string,
  body: string | undefined,
  headers: Record<string, string>,
): Promise<XopcRawHttpResponse> {
  const connection = http.createHttp();
  const requestHeaders: Record<string, string> = mergeClientMetadataHeaders({ 'Accept': 'application/json' });
  const keys = Object.keys(headers);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (headers[k] !== undefined && headers[k] !== '') requestHeaders[k] = headers[k];
  }
  if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
    requestHeaders['Content-Type'] = 'application/json';
  }
  const options: http.HttpRequestOptions = {
    method: http.RequestMethod.GET,
    customMethod: method,
    header: requestHeaders,
    expectDataType: http.HttpDataType.STRING,
    connectTimeout: 10000,
    readTimeout: 20000,
    maxRedirects: 0,
    usingCache: false,
  };
  if (body !== undefined) options.extraData = body;
  try {
    const res = await connection.request(secureOrigin(origin) + path, options);
    return {
      status: res.responseCode,
      body: typeof res.result === 'string' ? res.result : '',
    };
  } finally {
    connection.destroy();
  }
}

export class XopcTransport {
  async request(origin: string, path: string, method: string = 'GET', body: string = '', token: string = '',
    idempotencyKey: string = '', extraHeaders?: Record<string, string>): Promise<string> {
    if (!path.startsWith('/api/') || path.includes('#')) throw new Error('INVALID_API_PATH');
    const connection = http.createHttp();
    const resolvedOrigin = resolveTransportOrigin(origin);
    const headers: Record<string, string> = mergeClientMetadataHeaders({
      'Content-Type': 'application/json',
      'Authorization': token ? 'Bearer ' + token : ''
    });
    if (idempotencyKey) {
      headers['Idempotency-Key'] = idempotencyKey;
    }
    if (extraHeaders) {
      const keys = Object.keys(extraHeaders);
      for (let index = 0; index < keys.length; index++) {
        const key = keys[index];
        const value = extraHeaders[key];
        if (value !== undefined && value !== '') headers[key] = value;
      }
    }
    const readTimeoutMs = path === '/api/realtime/tickets' || path === '/api/health'
      ? 10000
      : path === '/api/memory/consolidate' || path === '/api/memory/quick-correct'
        ? 90000
        : 30000;
    const options: http.HttpRequestOptions = {
      method: http.RequestMethod.GET, customMethod: method, header: headers,
      expectDataType: http.HttpDataType.STRING, connectTimeout: 8000,
      readTimeout: readTimeoutMs,
      maxRedirects: 0, usingCache: false, maxLimit: MAX_RESPONSE_BYTES
    };
    if (body) options.extraData = body;
    try {
      const response = await signedHttpRequest(connection, resolvedOrigin + path, options);
      if (response.responseCode < 200 || response.responseCode >= 300) {
        const errorBody: string = typeof response.result === 'string' ? response.result : '';
        // The tunnel ingress returns an HTML 404 when its route is temporarily missing.
        if (response.responseCode === 404 && /^\s*(?:<!doctype\s+html\b|<html\b)/i.test(errorBody)) {
          throw new XopcHttpError(502);
        }
        throw new XopcHttpError(response.responseCode, errorBody);
      }
      if (typeof response.result !== 'string') throw new Error('INVALID_HTTP_RESPONSE');
      return response.result;
    } catch (error) {
      const code = (error as BusinessError).code;
      if (code === RESPONSE_TOO_LARGE_ERROR_CODE) throw new Error('RESPONSE_TOO_LARGE');
      if (NETWORK_ERROR_CODES.includes(code)) throw new XopcNetworkError(code);
      throw error as Error;
    } finally { connection.destroy(); }
  }
}
