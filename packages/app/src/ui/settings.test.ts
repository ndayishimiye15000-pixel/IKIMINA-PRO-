import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { expect, test } from 'vitest';

const settingsSource = await readFile(new URL('./settings.js', import.meta.url), 'utf8');

function settingsPage(state: any, put: (...args: any[]) => Promise<any>) {
  const el = (tag: string, props: Record<string, any> = {}, ...children: any[]) =>
    ({ tag, ...props, children: children.filter(Boolean) });
  const t = (key: string, values?: Record<string, unknown>) =>
    values ? key.replace(/\{(\w+)\}/g, (_match, name) => String(values[name])) : key;
  const form = (_path: string, fields: [string, string, ...unknown[]][]) => ({
    elements: Object.fromEntries(fields.map(([name]) => [name, { value: '' }])),
  });
  const pageSettings = runInNewContext(`${settingsSource}\npageSettings`, {
    el,
    form,
    icon: (name: string) => `[${name}]`,
    t,
    put,
    rawText: String,
    dashboardNumber: String,
    rwf: String,
    formatDate: (date: string) => date,
    msg: {},
    document: { title: '', querySelector: () => ({}) },
  }) as (state: any) => any[];
  return pageSettings(state);
}

function findNode(nodes: any[], predicate: (node: any) => boolean): any {
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    if (predicate(node)) return node;
    const found = findNode(node.children ?? [], predicate);
    if (found) return found;
  }
}

function managerState() {
  return {
    user: { role: 'manager' },
    group: { name: 'Group', shareValue: 1000, loansNeedGuarantors: false },
    cycle: { start: '2027-01-01', end: '2027-06-30' },
    expenses: [],
    settlements: [],
  };
}

test('manager sees a disabled cycle close-out with its opening date before cycle end', () => {
  const page = settingsPage(managerState(), async () => null);
  const heading = findNode(page, node => node.tag === 'h2' && node.children.includes('Cycle close-out'));
  const openingDate = findNode(page, node => node.children?.some(
    (child: any) => typeof child === 'string' && child.includes('Cycle close-out opens on 2027-07-01')));
  const closeButton = findNode(page, node => node.tag === 'button' && node.children.includes('Confirm and close cycle'));

  expect(heading).toBeDefined();
  expect(openingDate).toBeDefined();
  expect(closeButton.disabled).toBe(true);
  expect(page).not.toContain(false);
});

test('guarantor setting starts from saved state and keeps the checkbox in sync after saves', async () => {
  const state = managerState();
  state.group.loansNeedGuarantors = true;
  const calls: any[] = [];
  const page = settingsPage(state, async (path, data) => {
    calls.push([path, data]);
    return { loansNeedGuarantors: data.enabled };
  });
  const checkbox = findNode(page, node => node.tag === 'input' && node.type === 'checkbox');

  expect(checkbox.checked).toBe(true);
  checkbox.checked = false;
  await checkbox.onchange();
  expect(calls[0]).toEqual(['group/loan-guarantors', { enabled: false }]);
  expect(state.group.loansNeedGuarantors).toBe(false);
  expect(checkbox.checked).toBe(false);

  checkbox.checked = true;
  await checkbox.onchange();
  expect(calls[1]).toEqual(['group/loan-guarantors', { enabled: true }]);
  expect(state.group.loansNeedGuarantors).toBe(true);
  expect(checkbox.checked).toBe(true);
});
