import { expect, test } from '@qain/playwright'

test('first run against a missing baseline', async ({ page }) => {
  await page.setContent('<button>Pay</button>')
  await expect(page).toMatchStyleSnapshot({ path: process.env.QAIN_BASELINE })
})
