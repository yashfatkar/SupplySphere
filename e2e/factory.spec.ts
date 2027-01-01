import { type Browser, expect, type Page, test } from '@playwright/test';

async function open(browser: Browser, role: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/login');
  await page.getByRole('button', { name: new RegExp(`^${role}`) }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  return page;
}
const menu = (page: Page, name: string) => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true }).first().click();

test('from two orders that want the same bulbs to a customer who gets the lamps', async ({ browser }) => {
  const planner = await open(browser, 'Production planner');
  for (const code of ['WO-1029', 'WO-1030']) {
    await menu(planner, 'Work orders');
    await link(planner, code);
    await planner.getByRole('button', { name: 'Release and keep materials' }).click();
    if (code === 'WO-1029') await expect(planner.getByText('Released', { exact: true })).toBeVisible();
  }
  await expect(planner.getByRole('alert').filter({ hasText: 'Not enough material' })).toContainText('LED bulb (10 pc missing)');

  const keeper = await open(browser, 'Warehouse operator');
  await menu(keeper, 'Scan');
  await keeper.getByLabel('Code on the label').fill('wo-1029'); // a scanner types and presses Enter
  await keeper.getByLabel('Code on the label').press('Enter');
  await keeper.getByRole('button', { name: 'Bring everything to the line' }).click();
  await keeper.getByLabel('Good pieces').fill('100');
  await keeper.getByRole('button', { name: 'Book', exact: true }).click();
  await expect(keeper.getByText('Done', { exact: true })).toBeVisible();

  await menu(keeper, 'Customer orders');
  await link(keeper, 'CO-1011');
  await keeper.getByRole('button', { name: 'Pack the order' }).click();
  await expect(keeper.getByText('Desk lamp (32 of 90 pc)')).toBeVisible(); // not checked yet

  const quality = await open(browser, 'Quality inspector');
  await menu(quality, 'Quality checks');
  await quality.getByRole('row', { name: /Desk lamp/ }).filter({ hasText: 'Open' }).getByRole('link').click();
  await quality.getByLabel(/^Light/).fill('800');
  await quality.getByLabel(/^Insulation/).fill('5');
  await quality.getByRole('button', { name: 'Save the result' }).click();
  await expect(quality.getByText('Passed', { exact: true })).toBeVisible();

  await keeper.getByRole('button', { name: 'Pack the order' }).click();
  await expect(keeper.getByText('TRK', { exact: false })).toBeVisible({ timeout: 15_000 });
  await keeper.getByRole('button', { name: 'Hand over to the carrier' }).click();
  await expect(keeper.getByText('Sent', { exact: true }).first()).toBeVisible();
  await keeper.getByRole('button', { name: /Play the delivery/ }).click();
  await expect(keeper.getByText('Delivered', { exact: true }).first()).toBeVisible();

  await quality.getByRole('link', { name: /^BAT-/ }).click(); // the new batch knows its materials and its customer
  await expect(quality.getByText(/^Bright Bulbs, lot/).first()).toBeVisible();
  await expect(quality.getByText(/to Nova Hotels/)).toBeVisible();

  const admin = await open(browser, 'Administrator');
  await menu(admin, 'Problems');
  await expect(admin.getByText(/every bin agrees/)).toBeVisible();
});

test('a large order needs finance, goes to the supplier, and arrives', async ({ browser }) => {
  const finance = await open(browser, 'Finance officer');
  await menu(finance, 'Purchase orders');
  await link(finance, 'PO-1012');
  await finance.getByRole('button', { name: /^Approve/ }).click();
  await expect(finance.getByText('Sent', { exact: true })).toBeVisible({ timeout: 15_000 });

  const buyer = await open(browser, 'Procurement officer');
  await menu(buyer, 'Purchase orders');
  await link(buyer, 'PO-1012');
  await buyer.getByRole('button', { name: 'Confirm this date' }).click();
  await expect(buyer.getByText('Confirmed', { exact: true })).toBeVisible();

  const keeper = await open(browser, 'Warehouse operator');
  await menu(keeper, 'Purchase orders');
  await link(keeper, 'PO-1012');
  await keeper.getByLabel('Number on the delivery note').fill('DN-900');
  await keeper.getByLabel('Base plate: number of pallet').fill('7');
  await keeper.getByLabel('Base plate: lot number of the supplier').fill('M-77');
  await keeper.getByRole('button', { name: 'Book the goods' }).click();
  await expect(keeper.getByRole('alert').filter({ hasText: 'still open' })).toContainText('only 6 pallet');
  await keeper.getByLabel('Base plate: number of pallet').fill('2');
  await keeper.getByRole('button', { name: 'Book the goods' }).click();
  await expect(keeper.getByText('Base plate, 80 pc, lot M-77')).toBeVisible();
  await expect(keeper.getByText('On hold', { exact: true })).toBeVisible();
});

test('the planner sees advice, and a supplier sees only their own orders, also on a phone', async ({ browser }) => {
  const planner = await open(browser, 'Production planner');
  await menu(planner, 'What to buy and make');
  await expect(planner.getByText(/steps for the next weeks/)).toBeVisible();
  const supplier = await open(browser, 'Supplier');
  await supplier.setViewportSize({ width: 390, height: 800 });
  await supplier.getByRole('button', { name: 'Menu' }).click();
  await menu(supplier, 'Purchase orders');
  await expect(supplier.getByRole('cell', { name: 'Bright Bulbs' }).first()).toBeVisible();
  await expect(supplier.getByRole('cell', { name: 'Metro Metals' })).toHaveCount(0);
  await supplier.goto('/stock');
  await expect(supplier.getByRole('heading', { name: 'Good day' })).toBeVisible(); // not allowed, so back to the start
  expect(await supplier.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
