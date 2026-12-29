import { expect, type APIRequestContext, type Page } from "@playwright/test";

/** The local Supabase mail catcher (Mailpit), e.g. E2E_MAILPIT_URL=http://127.0.0.1:56324. */
export const mailpit = process.env.E2E_MAILPIT_URL;
/** For a test that signs in and then saves: a mock build signs in for real, but keeps saves in the page. */
export const realSaves = Boolean(mailpit) && process.env.NEXT_PUBLIC_USE_MOCKS !== "1";
export const NEEDS_REAL_SAVES = "saves to an account, which needs a mail catcher and a build without mocks";

/** How many times to look for the sign-in email, a second apart. */
const MAIL_TRIES = 30;
const MAIL_WAIT_MS = 1000;
/** Mailpit's search returns at most this many messages; plenty for one test address. */
const INBOX_PAGE = 200;

/**
 * The local Supabase project the app runs against. The app reads it from `.env.local`; the test runner doesn't, so it
 * loads that file here (variables already set win). CI has no `.env.local` and sets them itself.
 */
export function supabaseEnv(): { url: string; key: string } {
  try {
    process.loadEnvFile(".env.local");
  } catch {
    // No .env.local: rely on the environment.
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key)
    throw new Error("Signing in needs NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (apps/web/.env.local).");
  if (!url.includes("127.0.0.1") && !url.includes("localhost"))
    throw new Error(`Refusing to sign in against ${url}: not a local database.`);
  return { url, key };
}

/** What `read` finds in the newest sign-in email sent to `email`, as soon as one holds it. */
async function fromLatestEmail(
  request: APIRequestContext,
  email: string,
  read: (message: { HTML?: string; Text?: string }) => string | undefined,
): Promise<string> {
  for (let attempt = 0; attempt < MAIL_TRIES; attempt++) {
    const search = await request.get(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}&limit=1`);
    const id = (await search.json()).messages?.[0]?.ID as string | undefined;
    if (id) {
      const found = read(await (await request.get(`${mailpit}/api/v1/message/${id}`)).json());
      if (found) return found;
    }
    await new Promise((resolve) => setTimeout(resolve, MAIL_WAIT_MS));
  }
  throw new Error(`No sign-in email arrived for ${email}`);
}

/** The token hash in the link of the newest sign-in email sent to `email`. */
export const latestSignInTokenHash = (request: APIRequestContext, email: string) =>
  // The app's form signs in with PKCE, whose hashes start "pkce_"; a direct /otp call's are plain hex.
  fromLatestEmail(request, email, ({ HTML, Text }) => String(HTML ?? Text ?? "").match(/token_hash=([\w-]+)/)?.[1]);

/** The 6-digit code in the newest sign-in email sent to `email`. */
export const latestSignInCode = (request: APIRequestContext, email: string) =>
  fromLatestEmail(request, email, ({ Text }) => String(Text ?? "").match(/\b\d{6}\b/)?.[0]);

/**
 * Throws away everything Mailpit is holding for `email`.
 *
 * Tests that sign in as a fixed account (the seeded admin, say) rather than a fresh address share an inbox with
 * every earlier run, and `latestSignInTokenHash` can hand back a link from one of those — which the app correctly
 * refuses. Clearing first makes the next email the only one there is.
 */
export async function clearInbox(request: APIRequestContext, email: string) {
  const search = await request.get(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}&limit=${INBOX_PAGE}`);
  const ids = ((await search.json()).messages ?? []).map((message: { ID: string }) => message.ID);
  if (ids.length > 0) await request.delete(`${mailpit}/api/v1/messages`, { data: { IDs: ids } });
}

/**
 * Signs in and waits to land on `next`.
 *
 * A test can't drive Google's own pages, so it signs in through the emailed code: it fills in /sign-in's email form,
 * then opens the link in the email the local auth server sent to Mailpit.
 */
export async function signIn(page: Page, request: APIRequestContext, email: string, next: string) {
  supabaseEnv(); // Refuses unless the app runs against the local database.
  await clearInbox(request, email);
  await page.goto(`/sign-in?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a code" }).click();
  await expect(page.getByText(/We sent a 6-digit code/)).toBeVisible({ timeout: 30_000 });

  const hash = await latestSignInTokenHash(request, email);
  await page.goto(`/auth/confirm?next=${encodeURIComponent(next)}&token_hash=${hash}&type=email`);
  await page.waitForURL((url) => url.pathname === next, { timeout: 30_000 });
}
