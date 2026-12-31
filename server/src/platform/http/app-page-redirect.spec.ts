import type { Request, Response } from 'express';
import { appPageRedirect } from './app-page-redirect';

const ID = '99c284c4-2ba4-495c-8a67-d1e4b5638c62';

function open(
  path: string,
  query: Record<string, string> = {},
  host = 'api.example.com',
  method = 'GET',
  appUrl = 'https://app.example.com/',
): string | null {
  let target: string | null = null;
  const res = { redirect: (_status: number, url: string) => (target = url) };
  appPageRedirect(appUrl)(
    { method, path, query, headers: { host } } as unknown as Request,
    res as unknown as Response,
    () => undefined,
  );
  return target;
}

describe('appPageRedirect', () => {
  it('sends a project page to the web app, keeping only the share flag', () => {
    expect(open(`/projects/${ID}`)).toBe(`https://app.example.com/projects/${ID}`);
    expect(open(`/projects/${ID}`, { share: '1', next: 'https://evil.example' })).toBe(
      `https://app.example.com/projects/${ID}?share=1`,
    );
  });

  it('leaves everything else alone', () => {
    expect(open(`/api/projects/${ID}`)).toBeNull();
    expect(open('/projects//evil.example')).toBeNull();
    expect(open(`/projects/${ID}`, {}, 'api.example.com', 'POST')).toBeNull();
  });

  it('does not loop when the web app has the same host', () => {
    expect(open(`/projects/${ID}`, {}, 'app.example.com')).toBeNull();
  });

  it('ignores an app address without a scheme instead of failing to start', () => {
    expect(open(`/projects/${ID}`, {}, 'api.example.com', 'GET', 'app.example.com')).toBeNull();
  });
});
