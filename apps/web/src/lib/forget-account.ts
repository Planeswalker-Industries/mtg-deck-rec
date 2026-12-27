import { forgetStoreAccount } from "./store-preference";
import { forgetToursAccount } from "./tour-store";

/**
 * What the browser and the account both keep, asked for again: call it after a sign-in, a sign-out or an account deletion
 * that doesn't load the page again. Without it this page goes on treating the visitor as whoever they were before.
 */
export function forgetAccount(): void {
  forgetToursAccount();
  forgetStoreAccount();
}
