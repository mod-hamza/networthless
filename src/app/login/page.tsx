import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth-shell";
import { getContextOrNull } from "@/server/auth/session";
import { LoginForm } from "./login-form";

export const metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

export default async function LoginPage() {
  if (await getContextOrNull()) redirect("/dashboard");
  return (
    <AuthShell title="Back to face it" blurb="Sign in to your own server.">
      <LoginForm />
      <p className="text-center text-muted-foreground">
        No account on this server?{" "}
        <Link href="/register" className="font-semibold text-foreground underline underline-offset-4">
          Create one
        </Link>
      </p>
    </AuthShell>
  );
}
