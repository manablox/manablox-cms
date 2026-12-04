import { describe, expect, it } from 'vitest';
import { DEFAULT_ALLOWED_MIME_TYPES } from '../src/env.js';
import { extensionForMimeType, isActiveMimeType, normaliseMimeType } from '../src/mime.js';
import { narrowUploadRules, uploadTypeAllowed } from '../src/upload-rules.js';

const rules = (allowedMimeTypes: string[] | null) => ({ maxFileSize: 1, allowedMimeTypes });

describe('SEC-P1-2 active upload types', () => {
  it('are admitted only by their exact type, never by a family or an open list', () => {
    for (const type of [
      'text/html',
      'application/xhtml+xml',
      'text/xml',
      'application/xml',
      'text/javascript',
      'application/javascript',
      'text/css',
    ]) {
      expect(isActiveMimeType(type)).toBe(true);
      expect(uploadTypeAllowed(type, rules(null)), type).toBe(false);
      expect(uploadTypeAllowed(type, rules(['text/', 'application/'])), type).toBe(false);
      expect(uploadTypeAllowed(type, rules([type])), type).toBe(true);
    }
  });

  it('lets a space name one its instance admits by family', () => {
    const narrowed = narrowUploadRules(rules(['text/']), null, { allowedMimeTypes: ['text/html'] });
    expect(uploadTypeAllowed('text/html', narrowed)).toBe(true);
    expect(uploadTypeAllowed('text/html', rules(['text/']))).toBe(false);
  });

  it('keeps SVG an ordinary image', () => {
    expect(isActiveMimeType('image/svg+xml')).toBe(false);
    expect(uploadTypeAllowed('image/svg+xml', rules(DEFAULT_ALLOWED_MIME_TYPES))).toBe(true);
  });

  it('admits plain text, CSV and Markdown by default, no other text', () => {
    const defaults = rules(DEFAULT_ALLOWED_MIME_TYPES);
    for (const type of ['text/plain', 'text/csv', 'text/markdown']) {
      expect(uploadTypeAllowed(type, defaults), type).toBe(true);
    }
    for (const type of [
      'text/html',
      'text/css',
      'text/javascript',
      'text/xml',
      'text/x-shellscript',
    ]) {
      expect(uploadTypeAllowed(type, defaults), type).toBe(false);
    }
  });

  it('compares a declared type without case and parameters', () => {
    expect(normaliseMimeType(' Text/HTML; charset=utf-8 ')).toBe('text/html');
    expect(normaliseMimeType('')).toBe('application/octet-stream');
    expect(uploadTypeAllowed(normaliseMimeType('Text/HTML; charset=utf-8'), rules(null))).toBe(
      false,
    );
  });
});

describe('M13 storage extensions', () => {
  it('come from the type, none for an unknown one', () => {
    expect(extensionForMimeType('image/png')).toBe('png');
    expect(extensionForMimeType('image/jpeg')).toBe('jpg');
    expect(extensionForMimeType('image/svg+xml')).toBe('svg');
    expect(extensionForMimeType('application/pdf')).toBe('pdf');
    expect(extensionForMimeType('application/x-unknown')).toBe('');
  });
});
