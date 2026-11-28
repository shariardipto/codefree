// SPDX-License-Identifier: Apache-2.0
// Reviewable golden files for every format pair. A diff here is a behaviour change: review it, then update
// with `pnpm --filter @codefree/canonical test -u`.
import { describe, expect, it } from 'vitest';
import { FORMAT_IDS, FORMATS } from '../src/index.js';
import { parseStreamText, REQUESTS, RESPONSES, renderStreamText, STREAMS } from './helpers.js';

const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

describe('golden', () => {
  for (const from of FORMAT_IDS) {
    for (const to of FORMAT_IDS) {
      it(`${from} -> ${to}`, async () => {
        const req = FORMATS[to].buildRequest(FORMATS[from].parseRequest(REQUESTS[from]));
        await expect(json(req)).toMatchFileSnapshot(`golden/request.${from}.to.${to}.json`);
        const res = FORMATS[to].buildResponse(FORMATS[from].parseResponse(RESPONSES[from]));
        await expect(json(res)).toMatchFileSnapshot(`golden/response.${from}.to.${to}.json`);
        const stream = renderStreamText(to, parseStreamText(from, STREAMS[from]));
        await expect(stream).toMatchFileSnapshot(`golden/stream.${from}.to.${to}.sse`);
      });
    }
  }
});
