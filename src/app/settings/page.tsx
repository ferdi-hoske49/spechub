import { SettingsForm } from "@/components/settings/settings-form";

export const metadata = { title: "Settings · SpecHub" };

export default function SettingsPage() {
  return (
    <div className="max-w-4xl">
      <SettingsForm />
    </div>
  );
}
