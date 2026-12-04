import { describe, expect, it } from 'vitest';
import { smtpOptionsFromUrl } from '../src/mail.js';

/** A stored SMTP URL becomes plain options; nodemailer never sees the string. */

describe('SEC-P0-1 smtpOptionsFromUrl', () => {
  it('reads host, port, TLS and decoded credentials', () => {
    expect(
      smtpOptionsFromUrl('smtps://user%40example.com:p%40ss%3Fw@smtp.example.com:465'),
    ).toEqual({
      host: 'smtp.example.com',
      port: 465,
      secure: true,
      auth: { user: 'user@example.com', pass: 'p@ss?w' },
    });
    expect(smtpOptionsFromUrl('smtp://mail.example.com')).toEqual({
      host: 'mail.example.com',
      port: 587,
      secure: false,
    });
    expect(smtpOptionsFromUrl('smtps://mail.example.com/')).toMatchObject({ port: 465 });
    expect(smtpOptionsFromUrl(' SMTP://u:p@[2001:db8::25]:2525 ')).toEqual({
      host: '2001:db8::25',
      port: 2525,
      secure: false,
      auth: { user: 'u', pass: 'p' },
    });
  });

  it.each([
    ['a query, which nodemailer reads as transport options', 'smtp://h?sendmail=true&path=/bin/sh'],
    ['a query naming the sendmail transport', 'smtps://u:p@h:465/?transport=sendmail&args=x'],
    ['an empty query', 'smtp://h:25?'],
    ['a fragment', 'smtp://h:25#x'],
    ['another protocol', 'sendmail:///usr/sbin/sendmail'],
    ['a file URL', 'file:///etc/passwd'],
    ['an HTTP URL', 'https://smtp.example.com'],
    ['a path', 'smtp://h:25/etc'],
    ['no host', 'smtp://:25'],
    ['a port that is not a number', 'smtp://h:abc'],
    ['broken percent escapes', 'smtp://u:%E0%A4%A@h'],
    ['no URL at all', 'not a url'],
  ])('refuses %s', (_why, url) => {
    expect(() => smtpOptionsFromUrl(url)).toThrow(
      expect.objectContaining({ key: 'mail.invalidUrl' }),
    );
  });
});
