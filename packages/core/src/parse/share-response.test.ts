import { describe, expect, it } from 'vitest';
import { classifyShareResponse, decodeShareBody, type ShareResponseFacts } from './share-response';

const headers = (values: Record<string, string>) => ({ get: (name: string) => values[name.toLowerCase()] ?? null });

const response = (overrides: Partial<ShareResponseFacts> & { headerValues?: Record<string, string> } = {}): ShareResponseFacts => {
  const { headerValues = { 'content-type': 'application/json' }, ...rest } = overrides;
  return { status: 200, headers: headers(headerValues), body: '{"cards":[]}', expects: 'json', ...rest };
};

const CHALLENGE_PAGE =
  '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script></body></html>';

describe('classifyShareResponse', () => {
  it('passes normal responses', () => {
    expect(classifyShareResponse(response())).toBe('ok');
  });

  it('treats a Cloudflare challenge as a block at any status', () => {
    expect(
      classifyShareResponse(
        response({ status: 403, headerValues: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' }, body: '' }),
      ),
    ).toBe('bot_blocked');
    expect(classifyShareResponse(response({ status: 503, headerValues: { 'content-type': 'text/html' }, body: CHALLENGE_PAGE }))).toBe(
      'bot_blocked',
    );
    expect(classifyShareResponse(response({ status: 200, headerValues: { 'content-type': 'text/html' }, body: CHALLENGE_PAGE }))).toBe(
      'bot_blocked',
    );
  });

  it("never takes a deck's own words for a challenge on a page that answered normally", () => {
    const body =
      '<title>Cat deck - Deckbox</title><p>cf-browser-verification cf_chl_opt /cdn-cgi/challenge-platform/h/b error code: 1020</p>';
    expect(classifyShareResponse(response({ status: 200, body, expects: 'html' }))).toBe('ok');
    expect(classifyShareResponse(response({ status: 200, body: JSON.stringify({ description: body }) }))).toBe('ok');
    expect(classifyShareResponse(response({ status: 503, body, expects: 'html' }))).toBe('bot_blocked');
  });

  it('treats a 403 or 409 in an unexpected format as a block', () => {
    expect(
      classifyShareResponse(response({ status: 403, headerValues: { 'content-type': 'text/html' }, body: '<html>Forbidden</html>' })),
    ).toBe('bot_blocked');
    expect(classifyShareResponse(response({ status: 409, headerValues: { 'content-type': 'text/plain' }, body: 'Conflict' }))).toBe(
      'bot_blocked',
    );
  });

  it('treats a 403 or 409 in the site usual format as a private or unavailable list', () => {
    expect(classifyShareResponse(response({ status: 403, body: '{"detail":"You do not have permission to perform this action."}' }))).toBe(
      'not_public',
    );
    expect(classifyShareResponse(response({ status: 409, body: '{"error":"conflict"}' }))).toBe('not_public');
    expect(
      classifyShareResponse(
        response({ status: 403, headerValues: { 'content-type': 'text/html' }, body: '<html>Private</html>', expects: 'html' }),
      ),
    ).toBe('not_public');
  });

  it('does not count ordinary Cloudflare-served responses as blocks', () => {
    expect(
      classifyShareResponse(response({ headerValues: { 'content-type': 'application/json', server: 'cloudflare', 'cf-ray': 'abc' } })),
    ).toBe('ok');
  });

  it.each([
    ['a plain-text refusal', 'text/plain', 'error code: 1010', 'html'],
    ['its page', 'text/html', '<div id="cf-error-details"><h1>Access denied</h1></div>', 'html'],
    ['a refusal to a text file', 'text/html', '<p>Error code: 1020</p>', 'text'],
    ['a refusal in JSON', 'application/json', '{"title":"Error 1020: Access denied","status":403,"cloudflare_error":true}', 'json'],
  ] as const)("treats Cloudflare's own block page as a block: %s", (_what, type, body, expects) => {
    expect(classifyShareResponse(response({ status: 403, headerValues: { 'content-type': type }, body, expects }))).toBe('bot_blocked');
  });

  it("doesn't take a deck's own words for a block page", () => {
    const body = '<html><p>My deck. error code: 1010, cf-error-details</p></html>';
    expect(classifyShareResponse(response({ headerValues: { 'content-type': 'text/html' }, body, expects: 'html' }))).toBe('ok');
  });

  it("passes an ordinary page that carries Cloudflare's passive script", () => {
    const body = '<html><h1>Deck not found</h1><script>a.src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"</script></html>';
    const page = { headerValues: { 'content-type': 'text/html' }, body, expects: 'html' as const };
    expect(classifyShareResponse(response(page))).toBe('ok');
    expect(classifyShareResponse(response({ ...page, status: 404 }))).toBe('not_found');
  });

  it('says a redirect is one', () => {
    expect(classifyShareResponse(response({ status: 301, headerValues: {}, body: '', expects: 'html' }))).toBe('moved');
  });

  it('reports missing lists, rate limits and outages', () => {
    expect(classifyShareResponse(response({ status: 404 }))).toBe('not_found');
    expect(classifyShareResponse(response({ status: 400, body: '{"error":"No collection found."}' }))).toBe('not_found');
    expect(
      classifyShareResponse(response({ status: 400, headerValues: { 'content-type': 'text/html' }, body: '<html>Bad request</html>' })),
    ).toBe('unavailable');
    expect(classifyShareResponse(response({ status: 429 }))).toBe('rate_limited');
    expect(classifyShareResponse(response({ status: 502, headerValues: { 'content-type': 'text/html' }, body: 'Bad gateway' }))).toBe(
      'unavailable',
    );
  });
});

describe('decodeShareBody', () => {
  it('reads the encoding the response names, and UTF-8 otherwise', () => {
    expect(decodeShareBody(new Uint8Array([0x44, 0xfb, 0x6c]), 'text/plain;charset=ISO-8859-1')).toBe('Dûl');
    const utf8 = new TextEncoder().encode('Dûl');
    expect(decodeShareBody(utf8, 'text/html; charset=utf-8')).toBe('Dûl');
    expect(decodeShareBody(utf8, 'application/json')).toBe('Dûl');
    expect(decodeShareBody(utf8, null)).toBe('Dûl');
    expect(decodeShareBody(utf8, 'text/html; charset=nonsense')).toBe('Dûl');
  });
});
