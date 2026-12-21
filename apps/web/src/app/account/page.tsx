import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { DeleteAccount } from "@/components/auth/delete-account";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { TutorialsToggle } from "@/components/tour/tutorials-toggle";
import { CardAnimationsToggle } from "@/components/cards/card-animations-toggle";
import { isPlatformAdmin } from "@/lib/server/admin";
import { getCurrentUser } from "@/lib/server/auth";
import { buttonVariants } from "@/components/ui/button";
import Link from "next/link";
import { Sheet } from "@/components/ui/sheet";
import { PAGE_TITLE } from "@/lib/constants";
import { PageLoading } from "@/components/ui/page-loading";

export const metadata: Metadata = {
  title: "Your account",
  robots: { index: false, follow: false },
};

export default function AccountPage() {
  return (
    <Sheet aria-labelledby="account-heading" className="flex flex-col gap-4 max-w-prose">
      <h1 id="account-heading" className={PAGE_TITLE}>
        Your account
      </h1>
      <Suspense fallback={<PageLoading shape="form" label="Loading your account" inSheet />}>
        <AccountDetails />
      </Suspense>
    </Sheet>
  );
}

async function AccountDetails() {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in?next=/account");
  return (
    <>
      <p>
        Signed in as <span className="font-semibold">{user.email ?? "your Google account"}</span>.
      </p>
      <TutorialsToggle />
      <CardAnimationsToggle />
      {/* The link to /admin itself. The header only links an admin to /admin/reports, and only while reports are
          open. */}
      {(await isPlatformAdmin()) && (
        <div>
          <Link href="/admin" className={buttonVariants({ variant: "outline", className: "h-10 px-4" })}>
            Platform admin
          </Link>
        </div>
      )}
      <div>
        <SignOutButton />
      </div>
      <DeleteAccount />
    </>
  );
}
