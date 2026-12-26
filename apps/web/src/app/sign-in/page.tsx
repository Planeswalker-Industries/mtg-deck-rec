import type { Metadata } from "next";
import { Suspense } from "react";
import { SignInForm } from "@/components/auth/sign-in-form";
import { PageHero } from "@/components/ui/page-hero";

export const metadata: Metadata = {
  title: "Sign in",
  robots: { index: false, follow: false },
};

export default function SignInPage() {
  return (
    <PageHero landscapeArt id="sign-in-heading" heading="Sign in" intro={<p>Your collection and decks stay with your account.</p>}>
      <Suspense fallback={null}>
        <SignInForm googleEnabled={process.env.NEXT_PUBLIC_AUTH_GOOGLE === "1"} />
      </Suspense>
    </PageHero>
  );
}
