import { scrubQueryString, scrubUrl } from './scrub-url';

describe('scrubUrl', () => {
  it('redacts share tokens in paths', () => {
    expect(scrubUrl('/api/shared/abc123/graph')).toBe('/api/shared/[redacted]/graph');
    expect(scrubUrl('https://app.example/shared/xyz?x=1')).toBe('https://app.example/shared/[redacted]?x=1');
  });

  it('redacts one-time codes and tokens in the query', () => {
    expect(scrubUrl('/api/auth/oauth/google/callback?code=c1&state=s2&scope=email')).toBe(
      '/api/auth/oauth/google/callback?code=[redacted]&state=[redacted]&scope=email',
    );
    expect(scrubUrl('/?oauth_code=abc#x')).toBe('/?oauth_code=[redacted]#x');
    expect(scrubUrl('/?setup=t&oauth_link=l&oauth_provider=github')).toBe(
      '/?setup=[redacted]&oauth_link=[redacted]&oauth_provider=github',
    );
  });

  it('leaves other URLs alone', () => {
    expect(scrubUrl('/api/projects/p1?archived=true')).toBe('/api/projects/p1?archived=true');
    expect(scrubUrl(undefined)).toBeUndefined();
  });

  it('scrubs bare query strings', () => {
    expect(scrubQueryString('code=1&a=2')).toBe('code=[redacted]&a=2');
    expect(scrubQueryString('?token=1')).toBe('?token=[redacted]');
  });
});
