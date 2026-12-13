import type { Request, Response } from 'express';
import { dbAdminProxy, forwardedHeaders } from './db-admin-proxy';

describe('db admin proxy (security round 2, AZ-7 / AU-11)', () => {
  it('forwards only sqlite-web\'s own cookie and none of the app credentials', () => {
    const headers = forwardedHeaders(
      {
        headers: {
          host: 'app.example',
          cookie: 'access_token=jwt; session=flask; dd_guest=g',
          authorization: 'Bearer dbd_x',
          'x-share-token': 's',
          'x-guest-id': 'g',
          accept: 'text/html',
        },
      },
      8081,
    );
    expect(headers).toEqual({ host: 'app.example', cookie: 'session=flask', accept: 'text/html' });
  });

  it('rate-limits each client IP', () => {
    const handler = dbAdminProxy(1, 2);
    const statuses: number[] = [];
    const res = {
      status(code: number) {
        statuses.push(code);
        return this;
      },
      type() {
        return this;
      },
      send() {
        return this;
      },
    } as unknown as Response;
    // Each allowed call would hit the (absent) upstream: stub piping out.
    const req = (): Request =>
      ({ ip: '1.2.3.4', url: '/', method: 'GET', headers: {}, pipe: () => undefined }) as unknown as Request;
    handler(req(), res);
    handler(req(), res);
    handler(req(), res);
    expect(statuses).toEqual([429]);
  });
});
