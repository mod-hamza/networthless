import { PageHeader } from "@/components/page-header";
import { AppearanceForm } from "./appearance-form";

export const metadata = { title: "Appearance" };

export default function AppearancePage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Appearance" description="Light, dark, or whatever your OS decides." />
      <AppearanceForm />
    </div>
  );
}
