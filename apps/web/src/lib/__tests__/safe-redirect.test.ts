import { loginPath, safeNextPath } from '../safe-redirect';

describe('safeNextPath (open-redirect protection)', () => {
  it.each([
    ['/o/acme', '/o/acme'],
    ['/o/acme/settings?tab=general#x', '/o/acme/settings?tab=general#x'],
    ['/select-organization', '/select-organization'],
  ])('keeps same-origin path %s', (raw, expected) => {
    expect(safeNextPath(raw)).toBe(expected);
  });

  it.each([
    [null],
    [''],
    ['https://evil.example/o/acme'],
    ['//evil.example'],
    ['/\\evil.example'],
    ['/\t/evil.example'],
    ['/\n/evil.example'],
    ['javascript:alert(1)'],
    ['o/acme'],
    ['/login'],
    ['/login?next=/o/x'],
    ['/register'],
    ['/verify-email?status=verified'],
    ['/reset-password?token=abc'],
    [`/${'a'.repeat(3000)}`],
  ])('rejects %p', (raw) => {
    expect(safeNextPath(raw)).toBeNull();
  });

  it('builds login paths with an encoded next target', () => {
    expect(loginPath('/o/acme?x=1')).toBe('/login?next=%2Fo%2Facme%3Fx%3D1');
    expect(loginPath('//evil')).toBe('/login');
    expect(loginPath(undefined)).toBe('/login');
  });
});
