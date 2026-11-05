import Link from "next/link";
import { redirect } from "next/navigation";
import { getContextOrNull } from "@/server/auth/session";
import { RegisterForm } from "./register-form";

export const metadata = { title: "Create account" };
export const dynamic = "force-dynamic";

export default async function RegisterPage() {
  if (await getContextOrNull()) redirect("/dashboard");
  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-6">
        <div className="space-y-1 text-center">
          <h1 className="text-2xl font-semibold tracking-tight">
            Net <span className="text-primary">Worthless</span>
          </h1>
          <p className="text-sm text-muted-foreground">Make an account. The spreadsheet guilt is optional.</p>
        </div>
        <RegisterForm />
        <p className="text-center text-sm text-muted-foreground">
          Already have one?{" "}
          <Link href="/login" className="text-primary underline-offset-4 hover:underline">
            Sign in
          </Link>
        </p>
      </div>
    </main>
  );
}
