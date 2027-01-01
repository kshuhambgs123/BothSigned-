import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { publicLookup } from './public-address.js';
import { webhookUrlProblem } from './webhook-url.js';

const TIMEOUT_MS = 10_000;

export class WebhookFailed extends Error {}

/**
 * Sends one webhook request. Redirects are not followed, because they could lead to a private
 * address, and the answer's body is ignored. Error messages are shown to the requester, so they
 * never say anything about our own network.
 */
export function postWebhook(
  address: string,
  headers: Record<string, string>,
  body: string,
  { allowPrivate, timeoutMs = TIMEOUT_MS }: { allowPrivate: boolean; timeoutMs?: number },
): Promise<void> {
  const problem = webhookUrlProblem(address, allowPrivate);
  if (problem) return Promise.reject(new WebhookFailed(`The address ${problem}`));
  const url = new URL(address);
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const outgoing = request(
      url,
      {
        method: 'POST',
        headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) },
        // A new connection each time, so that the address is checked each time.
        agent: false,
        signal: AbortSignal.timeout(timeoutMs),
        ...(allowPrivate ? {} : { lookup: publicLookup }),
      },
      (response) => {
        const { statusCode = 0 } = response;
        response.destroy();
        if (statusCode >= 200 && statusCode < 300) resolve();
        else reject(new WebhookFailed(`The server answered with status ${statusCode}`));
      },
    );
    outgoing.on('error', (cause) => {
      const slow = cause.name === 'AbortError' || cause.name === 'TimeoutError';
      reject(
        new WebhookFailed(slow ? 'The server did not answer in time' : 'The connection failed', {
          cause,
        }),
      );
    });
    outgoing.end(body);
  });
}
