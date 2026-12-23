import { expect, test } from 'vitest';
import './translations.js';

test('every English translation key has a Kinyarwanda entry', () => {
  const translations = (globalThis as typeof globalThis & {
    IKIMINA_TRANSLATIONS: Record<string, Record<string, string>>;
  }).IKIMINA_TRANSLATIONS;

  expect(Object.keys(translations.en).sort()).toEqual(Object.keys(translations.rw).sort());
});
