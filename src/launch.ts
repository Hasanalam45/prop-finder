/**
 * Launch switch for paid features.
 *
 * `false` = free-only release: the license code stays in place but nothing
 * user-facing mentions Pro, license keys or the Prop Values view, and no
 * license check runs. To launch Pro:
 *   1. set this to `true` and GUMROAD_PRODUCT_ID in src/license.ts;
 *   2. merge scripts/pro-contributions.json back into package.json
 *      (license setting, "Enter Pro License Key" command and menu entries,
 *      Prop Values view and its welcome text);
 *   3. document Pro in README.md.
 * scripts/check-release.mjs enforces the product id once this is `true`.
 */
export const PRO_LAUNCHED = false;
