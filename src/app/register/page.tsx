import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth-shell";
import { getContextOrNull } from "@/server/auth/session";
import { RegisterForm } from "./register-form";

export const metadata = { title: "Create account" };
export const dynamic = "force-dynamic";

export default async function RegisterPage() {
  if (await getContextOrNull()) redirect("/dashboard");
  return (
    <AuthShell title="Open a tab" blurb="Make an account. The spreadsheet guilt is optional.">
      <RegisterForm />
      <p className="text-center text-muted-foreground">
        Already have one?{" "}
        <Link href="/login" className="font-semibold text-foreground underline underline-offset-4">
          Sign in
        </Link>
      </p>
    </AuthShell>
  );
}
