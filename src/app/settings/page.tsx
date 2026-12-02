import { SettingsForm } from "@/components/settings/settings-form";

export const metadata = { title: "Settings · SpecHub" };

export default function SettingsPage() {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-4xl space-y-2 px-6 pt-8">
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="text-sm text-muted-foreground">One Jira board, one GitHub repository, one change per ticket.</p>
        <div className="pt-4">
          <SettingsForm />
        </div>
      </div>
    </div>
  );
}
