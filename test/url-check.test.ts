import { describe, expect, it } from 'vitest';
import { checkEndpointUrl, isPublicAddress, UrlRejectedError } from '../src/lib/url-check.js';
import { fakeResolver } from './helpers/app.js';

const strict = { allowHttp: false, allowPrivate: false, resolve: fakeResolver };

describe('isPublicAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254', // cloud metadata service
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fe80::1',
    'fd12:3456::1',
    '::ffff:127.0.0.1', // IPv4-mapped IPv6
    '::ffff:a00:1', // same, hex form of 10.0.0.1
  ])('rejects %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700::1111', '::ffff:8.8.8.8'])('accepts %s', (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });
});

describe('checkEndpointUrl', () => {
  it('accepts a public https URL and normalises it', async () => {
    await expect(checkEndpointUrl('HTTPS://Hooks.Example.com/in', strict)).resolves.toBe('https://hooks.example.com/in');
  });

  it('accepts a host with only public IPv6 records', async () => {
    await expect(checkEndpointUrl('https://receiver.example.org/', strict)).resolves.toBe('https://receiver.example.org/');
  });

  it.each([
    ['not a url', 'not valid'],
    ['http://hooks.example.com/', 'must use https'],
    ['ftp://hooks.example.com/', 'must use https'],
    ['https://user:pass@hooks.example.com/', 'username or password'],
    ['https://127.0.0.1/', 'private'],
    ['https://[::1]:8080/', 'private'],
    ['https://internal.example.com/', 'private'],
    ['https://metadata.example.com/latest/meta-data', 'private'],
    ['https://sneaky.example.com/', 'private'], // one public and one private record
    ['https://nowhere.example.net/', 'could not be resolved'],
  ])('rejects %s', async (url, reason) => {
    const result = checkEndpointUrl(url, strict);
    await expect(result).rejects.toBeInstanceOf(UrlRejectedError);
    await expect(result).rejects.toThrow(reason);
  });

  it('rejects a very long URL', async () => {
    await expect(checkEndpointUrl(`https://hooks.example.com/${'a'.repeat(2100)}`, strict)).rejects.toThrow('longer');
  });

  it('allows http and private hosts only when local dev flags are on', async () => {
    const dev = { allowHttp: true, allowPrivate: true, resolve: fakeResolver };
    await expect(checkEndpointUrl('http://localhost:4000/hook', dev)).resolves.toBe('http://localhost:4000/hook');
  });
});
